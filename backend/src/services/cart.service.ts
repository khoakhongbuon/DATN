import prisma from '../config/prisma'
import { Prisma } from '@prisma/client'
import { evaluateCompatibility } from './pc-builder.service'

const productSelect: Prisma.ProductSelect = {
  id: true,
  name: true,
  slug: true,
  price: true,
  salePrice: true,
  stock: true,
  images: {
    select: { id: true, url: true, alt: true, sortOrder: true },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    take: 1,
  },
}

function notFound(message: string): never {
  throw { status: 404, message }
}

function validateQuantity(quantity: unknown): asserts quantity is number {
  if (typeof quantity !== 'number' || !Number.isInteger(quantity)) {
    throw { status: 400, message: 'quantity must be an integer' }
  }
  if (quantity <= 0) {
    throw { status: 400, message: 'quantity must be greater than 0' }
  }
}

async function ensureUser(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
  if (!user) notFound('User not found')
}

async function getOrCreateCart(userId: string) {
  const existing = await prisma.cart.findFirst({ where: { userId } })
  return existing ?? prisma.cart.create({ data: { userId } })
}

export async function getCart(userId: string) {
  await ensureUser(userId)
  return prisma.cart.findFirst({
    where: { userId },
    include: { items: { include: { product: { select: productSelect } } } },
  })
}

export async function addItem(userId: string, productId: unknown, quantity: unknown) {
  await ensureUser(userId)
  if (typeof productId !== 'string' || productId.trim() === '') {
    throw { status: 400, message: 'productId is required' }
  }
  validateQuantity(quantity)

  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { id: true, stock: true, isActive: true },
  })
  if (!product || !product.isActive) notFound('Product not found')

  const cart = await getOrCreateCart(userId)
  const existing = await prisma.cartItem.findUnique({
    where: { cartId_productId: { cartId: cart.id, productId } },
  })
  const nextQuantity = (existing?.quantity ?? 0) + quantity
  if (nextQuantity > product.stock) {
    throw { status: 409, message: 'Requested quantity exceeds product stock' }
  }

  return prisma.cartItem.upsert({
    where: { cartId_productId: { cartId: cart.id, productId } },
    create: { cartId: cart.id, productId, quantity },
    update: { quantity: nextQuantity },
    include: { product: { select: productSelect } },
  })
}

async function getOwnedItem(userId: string, itemId: string) {
  const item = await prisma.cartItem.findFirst({
    where: { id: itemId, cart: { userId } },
    include: { product: { select: { id: true, stock: true } } },
  })
  if (!item) notFound('Cart item not found')
  return item
}

export async function updateItem(userId: string, itemId: string, quantity: unknown) {
  validateQuantity(quantity)
  const item = await getOwnedItem(userId, itemId)
  if (quantity > item.product.stock) {
    throw { status: 409, message: 'Requested quantity exceeds product stock' }
  }

  return prisma.cartItem.update({
    where: { id: itemId },
    data: { quantity },
    include: { product: { select: productSelect } },
  })
}

export async function deleteItem(userId: string, itemId: string) {
  await getOwnedItem(userId, itemId)
  await prisma.cartItem.delete({ where: { id: itemId } })
}

export async function clearItems(userId: string) {
  await ensureUser(userId)
  const cart = await prisma.cart.findFirst({ where: { userId }, select: { id: true } })
  if (!cart) return
  await prisma.cartItem.deleteMany({ where: { cartId: cart.id } })
}

export type AddItemsBatchDeps = {
  findUserById?: (userId: string) => Promise<{ id: string } | null>
  runTransaction?: <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>
}

export async function addItemsBatch(
  userId: string,
  rawItems: unknown,
  options: { verifyPcBuild?: boolean } = {},
  deps: AddItemsBatchDeps = {},
) {
  if (deps.findUserById) {
    const user = await deps.findUserById(userId)
    if (!user) notFound('User not found')
  } else {
    await ensureUser(userId)
  }
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw { status: 400, message: 'Danh sách sản phẩm không hợp lệ.' }
  }

  const mergedQuantities = new Map<string, number>()
  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object') {
      throw { status: 400, message: 'Thông tin sản phẩm không hợp lệ.' }
    }
    const { productId, quantity } = rawItem as { productId?: unknown; quantity?: unknown }
    if (typeof productId !== 'string' || productId.trim() === '') {
      throw { status: 400, message: 'productId is required' }
    }
    validateQuantity(quantity)
    const normalizedId = productId.trim()
    mergedQuantities.set(normalizedId, (mergedQuantities.get(normalizedId) ?? 0) + quantity)
  }

  const productIds = Array.from(mergedQuantities.keys())

  const runTransaction = deps.runTransaction ?? ((fn) => prisma.$transaction(fn))

  return runTransaction(async (tx) => {
    const products = await tx.product.findMany({
      where: { id: { in: productIds }, isActive: true },
      include: {
        category: true,
        brand: true,
        specifications: true,
      },
    })

    const productMap = new Map(products.map((product) => [product.id, product]))
    const missingId = productIds.find((id) => !productMap.has(id))
    if (missingId) {
      throw { status: 404, message: 'Một hoặc nhiều sản phẩm không tồn tại hoặc đã ngừng kinh doanh.' }
    }

    const orderedProducts = productIds.map((id) => productMap.get(id)!)

    if (options.verifyPcBuild) {
      const compatibility = evaluateCompatibility(orderedProducts)
      if (!compatibility.compatible) {
        throw {
          status: 400,
          message: compatibility.errors[0] || 'Cấu hình PC không tương thích.',
        }
      }
      if (compatibility.missingRequiredComponents.length > 0) {
        throw {
          status: 400,
          message: `Cấu hình còn thiếu linh kiện bắt buộc: ${compatibility.missingRequiredComponents.join(', ')}.`,
        }
      }
      if (compatibility.outOfStockIds.length > 0) {
        throw {
          status: 409,
          message: 'Một hoặc nhiều linh kiện trong cấu hình đã hết hàng.',
        }
      }
    }

    const existingCart = await tx.cart.findFirst({ where: { userId } })
    const cart = existingCart ?? (await tx.cart.create({ data: { userId } }))

    const existingItems = await tx.cartItem.findMany({
      where: { cartId: cart.id, productId: { in: productIds } },
    })
    const existingQtyMap = new Map(existingItems.map((item) => [item.productId, item.quantity]))

    for (const [productId, quantity] of mergedQuantities.entries()) {
      const product = productMap.get(productId)!
      const nextQuantity = (existingQtyMap.get(productId) ?? 0) + quantity
      if (nextQuantity > product.stock) {
        throw {
          status: 409,
          message: `Sản phẩm "${product.name}" không đủ tồn kho (còn ${product.stock}).`,
        }
      }
    }

    for (const [productId, quantity] of mergedQuantities.entries()) {
      const nextQuantity = (existingQtyMap.get(productId) ?? 0) + quantity
      await tx.cartItem.upsert({
        where: { cartId_productId: { cartId: cart.id, productId } },
        create: { cartId: cart.id, productId, quantity },
        update: { quantity: nextQuantity },
      })
    }

    return tx.cart.findUnique({
      where: { id: cart.id },
      include: { items: { include: { product: { select: productSelect } } } },
    })
  })
}
