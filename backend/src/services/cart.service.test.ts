import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import type { Prisma } from '@prisma/client'
import type { AddItemsBatchDeps } from './cart.service'

const originalDatabaseUrl = process.env.DATABASE_URL
process.env.DATABASE_URL = 'postgresql://localhost:5432/pc_store_unit_test'

function buildSampleProducts(overrides: Record<string, Partial<{ stock: number; isActive: boolean; socket: string }>> = {}) {
  const base = [
    {
      id: 'cpu-1',
      name: 'AMD Ryzen 5 7600',
      slug: 'ryzen-5-7600',
      price: 5000000,
      salePrice: 4800000,
      stock: 5,
      isActive: true,
      category: { id: 'cat-cpu', name: 'CPU', slug: 'cpu' },
      brand: null,
      specifications: [{ id: 's-cpu', productId: 'cpu-1', productType: 'CPU', socket: 'AM5', tdp: 65 }],
    },
    {
      id: 'mb-1',
      name: 'MSI B650M',
      slug: 'msi-b650m',
      price: 3500000,
      salePrice: null,
      stock: 4,
      isActive: true,
      category: { id: 'cat-mb', name: 'Mainboard', slug: 'mainboard' },
      brand: null,
      specifications: [{ id: 's-mb', productId: 'mb-1', productType: 'MAINBOARD', socket: 'AM5', ramType: 'DDR5', formFactor: 'Micro-ATX', ramSlots: 4, maxRam: 128 }],
    },
    {
      id: 'ram-1',
      name: 'DDR5 32GB',
      slug: 'ddr5-32gb',
      price: 2500000,
      salePrice: null,
      stock: 6,
      isActive: true,
      category: { id: 'cat-ram', name: 'RAM', slug: 'ram' },
      brand: null,
      specifications: [{ id: 's-ram', productId: 'ram-1', productType: 'RAM', type: 'DDR5', modules: 2, capacity: 32 }],
    },
    {
      id: 'ssd-1',
      name: 'NVMe 1TB',
      slug: 'nvme-1tb',
      price: 1500000,
      salePrice: null,
      stock: 8,
      isActive: true,
      category: { id: 'cat-ssd', name: 'Storage', slug: 'storage' },
      brand: null,
      specifications: [{ id: 's-ssd', productId: 'ssd-1', productType: 'STORAGE' }],
    },
    {
      id: 'psu-1',
      name: 'PSU 650W',
      slug: 'psu-650w',
      price: 1600000,
      salePrice: null,
      stock: 4,
      isActive: true,
      category: { id: 'cat-psu', name: 'PSU', slug: 'psu' },
      brand: null,
      specifications: [{ id: 's-psu', productId: 'psu-1', productType: 'PSU', wattage: 650 }],
    },
    {
      id: 'case-1',
      name: 'Case mATX',
      slug: 'case-matx',
      price: 1200000,
      salePrice: null,
      stock: 3,
      isActive: true,
      category: { id: 'cat-case', name: 'Case', slug: 'case' },
      brand: null,
      specifications: [{ id: 's-case', productId: 'case-1', productType: 'CASE', motherboardSupport: 'Micro-ATX, Mini-ITX' }],
    },
  ]

  return base.map((item) => {
    const ov = overrides[item.id]
    if (!ov) return item
    return {
      ...item,
      ...(typeof ov.stock === 'number' ? { stock: ov.stock } : {}),
      ...(typeof ov.isActive === 'boolean' ? { isActive: ov.isActive } : {}),
      specifications: ov.socket
        ? [{ ...item.specifications[0], socket: ov.socket }]
        : item.specifications,
    }
  })
}

function createMockDeps(
  products: ReturnType<typeof buildSampleProducts>,
  upserts: Array<{ productId: string; quantity: number }>,
  existingItems: Array<{ productId: string; quantity: number }> = [],
): AddItemsBatchDeps {
  return {
    findUserById: async (userId) => ({ id: userId }),
    runTransaction: async (fn) => {
      const tx = {
        product: {
          findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
            products.filter((p) => p.isActive && where.id.in.includes(p.id)),
        },
        cart: {
          findFirst: async () => ({ id: 'cart-1', userId: 'user-1' }),
          create: async () => ({ id: 'cart-1', userId: 'user-1' }),
          findUnique: async () => ({
            id: 'cart-1',
            items: upserts.map((u, idx) => ({ id: `ci-${idx}`, cartId: 'cart-1', ...u })),
          }),
        },
        cartItem: {
          findMany: async () => existingItems,
          upsert: async ({ create }: { create: { productId: string; quantity: number } }) => {
            upserts.push({ productId: create.productId, quantity: create.quantity })
            return create
          },
        },
      } as unknown as Prisma.TransactionClient
      return fn(tx)
    },
  }
}

test('addItemsBatch adds valid PC build atomically and merges existing cart quantities', async () => {
  const { addItemsBatch } = await import('./cart.service')
  const products = buildSampleProducts()
  const upserts: Array<{ productId: string; quantity: number }> = []
  const deps = createMockDeps(products, upserts, [{ productId: 'cpu-1', quantity: 1 }])

  const result = await addItemsBatch(
    'user-1',
    [
      { productId: 'cpu-1', quantity: 1 },
      { productId: 'mb-1', quantity: 1 },
      { productId: 'ram-1', quantity: 1 },
      { productId: 'ssd-1', quantity: 1 },
      { productId: 'psu-1', quantity: 1 },
      { productId: 'case-1', quantity: 1 },
    ],
    { verifyPcBuild: true },
    deps,
  )

  assert.equal(upserts.length, 6)
  assert.equal(result?.items.length, 6)
})

test('addItemsBatch rejects incomplete, incompatible, inactive, or out-of-stock builds without writing CartItem', async () => {
  const { addItemsBatch } = await import('./cart.service')
  const upserts: Array<{ productId: string; quantity: number }> = []

  // 1. Missing required components
  await assert.rejects(
    () => addItemsBatch('user-1', [{ productId: 'cpu-1', quantity: 1 }, { productId: 'mb-1', quantity: 1 }], { verifyPcBuild: true }, createMockDeps(buildSampleProducts(), upserts)),
    (err: { status?: number; message?: string }) => err.status === 400 && Boolean(err.message?.includes('thiếu linh kiện bắt buộc')),
  )

  // 2. Incompatible socket
  await assert.rejects(
    () =>
      addItemsBatch(
        'user-1',
        ['cpu-1', 'mb-1', 'ram-1', 'ssd-1', 'psu-1', 'case-1'].map((productId) => ({ productId, quantity: 1 })),
        { verifyPcBuild: true },
        createMockDeps(buildSampleProducts({ 'mb-1': { socket: 'LGA1700' } }), upserts),
      ),
    (err: { status?: number; message?: string }) => err.status === 400 && Boolean(err.message?.includes('Socket CPU')),
  )

  // 3. Out of stock
  await assert.rejects(
    () =>
      addItemsBatch(
        'user-1',
        ['cpu-1', 'mb-1', 'ram-1', 'ssd-1', 'psu-1', 'case-1'].map((productId) => ({ productId, quantity: 1 })),
        { verifyPcBuild: true },
        createMockDeps(buildSampleProducts({ 'case-1': { stock: 0 } }), upserts),
      ),
    (err: { status?: number; message?: string }) => err.status === 409 && Boolean(err.message?.includes('hết hàng')),
  )

  // 4. Inactive product
  await assert.rejects(
    () =>
      addItemsBatch(
        'user-1',
        ['cpu-1', 'mb-1', 'ram-1', 'ssd-1', 'psu-1', 'case-1'].map((productId) => ({ productId, quantity: 1 })),
        { verifyPcBuild: true },
        createMockDeps(buildSampleProducts({ 'psu-1': { isActive: false } }), upserts),
      ),
    (err: { status?: number; message?: string }) => err.status === 404 && Boolean(err.message?.includes('ngừng kinh doanh')),
  )

  assert.equal(upserts.length, 0)
})

after(() => {
  if (originalDatabaseUrl === undefined) {
    delete process.env.DATABASE_URL
  } else {
    process.env.DATABASE_URL = originalDatabaseUrl
  }
})
