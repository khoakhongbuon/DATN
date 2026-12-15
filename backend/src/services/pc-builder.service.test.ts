import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import type { CompatibilityCandidate } from './pc-builder.service'

const originalDatabaseUrl = process.env.DATABASE_URL
process.env.DATABASE_URL = 'postgresql://localhost:5432/pc_store_unit_test'

type Spec = Record<string, string | number | null>

function product(
  id: string,
  productType: string,
  specifications: Spec = {},
  price = 100000,
  salePrice: number | null = null,
): CompatibilityCandidate {
  return {
    id,
    name: `${productType} ${id}`,
    price,
    salePrice,
    category: { id: `category-${productType}`, name: productType, slug: productType.toLowerCase() },
    brand: null,
    specifications: [{
      id: `spec-${id}`,
      productId: id,
      productType,
      ...specifications,
    }],
  }
}

async function evaluateCompatibility(products: CompatibilityCandidate[]) {
  const service = await import('./pc-builder.service')
  return service.evaluateCompatibility(products)
}

test('reports mismatched CPU and motherboard sockets as a hard error', async () => {
  const result = await evaluateCompatibility([
    product('cpu-1', 'CPU', { socket: 'AM5' }),
    product('board-1', 'MAINBOARD', { socket: 'LGA1700' }),
  ])

  assert.equal(result.compatible, false)
  assert.match(result.errors.join(' '), /Socket CPU/)
})

test('rejects incompatible RAM type, module count, and capacity', async () => {
  const result = await evaluateCompatibility([
    product('board-1', 'MAINBOARD', { ramType: 'DDR5', ramSlots: 1, maxRam: 16 }),
    product('ram-1', 'RAM', { type: 'DDR4', modules: 2, capacity: 32 }),
  ])

  assert.equal(result.compatible, false)
  assert.match(result.errors.join(' '), /Loại RAM của mainboard/)
  assert.match(result.errors.join(' '), /vượt quá số khe RAM của mainboard/)
  assert.match(result.errors.join(' '), /vượt quá mức tối đa mainboard hỗ trợ/)
})

test('rejects a GPU or cooler that exceeds the case clearance', async () => {
  const result = await evaluateCompatibility([
    product('gpu-1', 'GPU', { length: 350, powerConsumption: 250 }),
    product('cooler-1', 'COOLER', { height: 170 }),
    product('case-1', 'CASE', { gpuClearance: 320, cpuCoolerClearance: 160 }),
  ])

  assert.equal(result.compatible, false)
  assert.match(result.errors.join(' '), /GPU dài/)
  assert.match(result.errors.join(' '), /Tản nhiệt CPU cao/)
})

test('rejects a PSU that is materially below the recommended wattage', async () => {
  const result = await evaluateCompatibility([
    product('cpu-1', 'CPU', { tdp: 200 }),
    product('gpu-1', 'GPU', { powerConsumption: 250 }),
    product('psu-1', 'PSU', { wattage: 500 }),
  ])

  assert.equal(result.compatible, false)
  assert.equal(result.estimatedPower, 533)
  assert.equal(result.recommendedPSU, 700)
  assert.match(result.errors.join(' '), /Công suất PSU/)
})

test('estimates 7800X3D and RTX 5070 with a CPU TDP fallback and NVIDIA PSU floor', async () => {
  const cpu = product('cpu-7800x3d', 'CPU', { tdp: null })
  cpu.name = 'AMD Ryzen 7 7800X3D'
  const gpu = product('gpu-rtx-5070', 'GPU', { powerConsumption: 250 })
  gpu.name = 'NVIDIA GeForce RTX 5070'

  const result = await evaluateCompatibility([cpu, gpu])

  assert.equal(result.estimatedPower, 453)
  assert.equal(result.recommendedPSU, 650)
  assert.ok(result.warnings.some((warning) => warning.includes('đang dùng mức TDP 120 W do hãng công bố')))
  assert.ok(result.warnings.some((warning) => warning.includes('Công suất thiết kế sau dự phòng 30%: 589 W')))
  assert.ok(result.warnings.some((warning) => warning.includes('Mức tối thiểu do NVIDIA khuyến nghị: 650 W')))
})

test('estimates a low-power AMD CPU and GPU without returning an unrounded PSU size', async () => {
  const result = await evaluateCompatibility([
    product('cpu-low-amd', 'CPU', { tdp: 65 }),
    product('gpu-low', 'GPU', { powerConsumption: 75 }),
  ])

  assert.equal(result.estimatedPower, 223)
  assert.equal(result.recommendedPSU, 450)
})

test('sizes a high-power CPU and RTX 5090 for headroom and the vendor system minimum', async () => {
  const gpu = product('gpu-rtx-5090', 'GPU', { powerConsumption: 575 })
  gpu.name = 'NVIDIA GeForce RTX 5090'

  const result = await evaluateCompatibility([
    product('cpu-high', 'CPU', { tdp: 170 }),
    gpu,
  ])

  assert.equal(result.estimatedPower, 828)
  assert.equal(result.recommendedPSU, 1200)
})

test('supports AMD CPU and NVIDIA GPU power specifications together', async () => {
  const gpu = product('gpu-5070-amd-cpu', 'GPU', { powerConsumption: 250 })
  gpu.name = 'GeForce RTX 5070'
  const result = await evaluateCompatibility([
    product('cpu-amd', 'CPU', { tdp: 65 }),
    gpu,
  ])

  assert.equal(result.estimatedPower, 398)
  assert.equal(result.recommendedPSU, 650)
})

test('supports Intel CPU and NVIDIA GPU power specifications together', async () => {
  const gpu = product('gpu-5070-intel-cpu', 'GPU', { powerConsumption: 250 })
  gpu.name = 'GeForce RTX 5070'
  const result = await evaluateCompatibility([
    product('cpu-intel', 'CPU', { tdp: 65 }),
    gpu,
  ])

  assert.equal(result.estimatedPower, 398)
  assert.equal(result.recommendedPSU, 650)
})

test('accounts for multiple RAM modules and SSD/HDD drives', async () => {
  const result = await evaluateCompatibility([
    product('cpu-storage', 'CPU', { tdp: 65 }),
    product('gpu-storage', 'GPU', { powerConsumption: 75 }),
    product('board-storage', 'MAINBOARD'),
    product('ram-kit-a', 'RAM', { modules: 2 }),
    product('ram-kit-b', 'RAM', { modules: 2 }),
    product('storage-nvme', 'STORAGE', { storageInterface: 'NVMe' }),
    product('storage-hdd', 'STORAGE', { rpm: 7200 }),
  ])

  assert.equal(result.estimatedPower, 243)
  assert.equal(result.recommendedPSU, 450)
})

test('accounts for an AIO cooler and an explicit case fan count', async () => {
  const aio = product('aio-1', 'COOLER')
  aio.name = '240mm AIO liquid cooler'
  const caseProduct = product('case-fans', 'CASE')
  caseProduct.specifications![0].extra = { fanCount: 6 }

  const result = await evaluateCompatibility([
    product('cpu-cooling', 'CPU', { tdp: 65 }),
    product('gpu-cooling', 'GPU', { powerConsumption: 75 }),
    aio,
    caseProduct,
  ])

  assert.equal(result.estimatedPower, 241)
  assert.equal(result.recommendedPSU, 450)
})

test('uses conservative fallbacks and warnings when CPU and GPU power data are missing', async () => {
  const result = await evaluateCompatibility([
    product('cpu-unknown', 'CPU'),
    product('gpu-unknown', 'GPU'),
  ])

  assert.equal(Number.isFinite(result.estimatedPower), true)
  assert.equal(Number.isFinite(result.recommendedPSU), true)
  assert.equal(result.estimatedPower, 983)
  assert.equal(result.recommendedPSU, 1300)
  assert.ok(result.warnings.some((warning) => warning.includes('Chưa có dữ liệu công suất CPU')))
  assert.ok(result.warnings.some((warning) => warning.includes('Chưa có dữ liệu công suất GPU')))
})

test('applies one 30 percent PSU design reserve without double-counting GPU transient power', async () => {
  const result = await evaluateCompatibility([
    product('cpu-transient', 'CPU', { tdp: 125 }),
    product('gpu-transient', 'GPU', { powerConsumption: 350 }),
  ])

  assert.equal(result.estimatedPower, 558)
  assert.equal(result.recommendedPSU, 750)
  assert.ok(result.warnings.some((warning) => warning.includes('Công suất thiết kế sau dự phòng 30%: 726 W')))
})

test('rejects a PSU below the rounded recommendation for a 16-pin RTX 5070', async () => {
  const gpu = product('gpu-5070-low-psu', 'GPU', {
    powerConsumption: 250,
    powerConnector: '1 x 16-pin',
  })
  gpu.name = 'NVIDIA GeForce RTX 5070'

  const result = await evaluateCompatibility([
    product('cpu-5070-low-psu', 'CPU', { tdp: 120 }),
    gpu,
    product('psu-500', 'PSU', { wattage: 500, connectors: '2 x 8-pin PCIe' }),
  ])

  assert.equal(result.recommendedPSU, 650)
  assert.ok(result.errors.some((error) => error.includes('Công suất PSU')))
  assert.ok(result.warnings.some((warning) => warning.includes('16-pin')))
})

test('calculates sale-price totals and preserves the component summary', async () => {
  const result = await evaluateCompatibility([
    product('cpu-1', 'CPU', { socket: 'AM5' }, 1000000, 850000),
    product('storage-1', 'STORAGE', { capacityGB: 1000 }, 500000),
  ])

  assert.equal(result.compatible, true)
  assert.equal(result.totalPrice, 1350000)
  assert.equal(result.summary.selectedComponents, 2)
  assert.deepEqual(result.summary.types, ['CPU', 'STORAGE'])
  assert.equal(result.components[0].unitPrice, 850000)
  assert.equal(result.components[0].salePrice, 850000)
})

test('reports missing specifications, unknown connectors, and PCIe generation differences', async () => {
  const gpu = product('gpu-1', 'GPU', {
    powerConsumption: 200,
    powerConnector: '8-pin',
    interface: 'PCIe 5.0',
  })
  const motherboard = product('board-1', 'MAINBOARD', { pcieVersion: 'PCIe 4.0' })
  const psu = product('psu-1', 'PSU', { wattage: 850 })
  const noSpecification = product('cpu-1', 'CPU')
  noSpecification.specifications = []

  const result = await evaluateCompatibility([gpu, motherboard, psu, noSpecification])

  assert.equal(result.compatible, true)
  assert.ok(result.warnings.some((warning) => warning.includes('chưa có dữ liệu thông số')))
  assert.ok(result.warnings.some((warning) => warning.includes('đầu cấp nguồn giữa GPU và PSU')))
  assert.ok(result.warnings.some((warning) => warning.includes('khác thế hệ với GPU')))
})

test('correctly distinguishes CPU and Cooler even when productType is missing or slug contains cpu', async () => {
  const coolerWithoutProductType: CompatibilityCandidate = {
    id: 'cooler-missing-type',
    name: 'Thermalright Peerless Assassin 120 SE',
    price: 800000,
    salePrice: null,
    category: { id: 'cat-cooler', name: 'CPU Cooler', slug: 'cpu-cooler' },
    brand: null,
    specifications: [{ id: 'spec-c1', productId: 'cooler-missing-type', height: 155 }],
  }

  const coolerByName: CompatibilityCandidate = {
    id: 'cooler-name',
    name: 'DeepCool AK620 CPU Air Cooler',
    price: 1200000,
    salePrice: null,
    category: null,
    brand: null,
    specifications: [{ id: 'spec-c2', productId: 'cooler-name', height: 160 }],
  }

  const cpuWithoutProductType: CompatibilityCandidate = {
    id: 'cpu-missing-type',
    name: 'Intel Core i5-13400F Processor',
    price: 4500000,
    salePrice: null,
    category: { id: 'cat-cpu', name: 'CPU', slug: 'cpu' },
    brand: null,
    specifications: [{ id: 'spec-cpu1', productId: 'cpu-missing-type', socket: 'LGA1700', tdp: 65 }],
  }

  const result = await evaluateCompatibility([coolerWithoutProductType, coolerByName, cpuWithoutProductType])
  const types = result.components.map((c) => ({ id: c.id, type: c.type }))

  assert.deepEqual(types, [
    { id: 'cooler-missing-type', type: 'COOLER' },
    { id: 'cooler-name', type: 'COOLER' },
    { id: 'cpu-missing-type', type: 'CPU' },
  ])
})

test('evaluates GPU and PSU connector compatibility accurately (Rule R9)', async () => {
  // 1. 16-pin GPU with legacy 8-pin PSU -> Requires adapter warning
  const gpu16Pin = product('gpu-16pin', 'GPU', {
    powerConsumption: 285,
    powerConnector: '1 x 16-pin (12VHPWR)',
  })
  const psu8Pin = product('psu-8pin', 'PSU', {
    wattage: 850,
    connectors: '2 x 8-pin PCIe',
  })
  const result1 = await evaluateCompatibility([gpu16Pin, psu8Pin])
  assert.ok(
    result1.warnings.some((w) => w.includes('16-pin (12VHPWR)') && w.includes('adapter')),
    'Should warn that 16-pin GPU on 8-pin PSU requires adapter',
  )

  // 2. 16-pin GPU with ATX 3.0 PSU having native 16-pin -> Compatible, no warning
  const psu16Pin = product('psu-16pin', 'PSU', {
    wattage: 850,
    connectors: '1 x 24-pin, 2 x 8-pin, 4 x 8-pin, 1 x 16-pin, 1 x 12vhpwr, 8 x sata',
  })
  const result2 = await evaluateCompatibility([gpu16Pin, psu16Pin])
  assert.ok(
    !result2.warnings.some((w) => w.includes('16-pin')),
    'Native 16-pin PSU should not trigger adapter warning',
  )

  // 3. 8-pin GPU with sufficient 8-pin PSU -> Compatible, no warning
  const gpu8Pin = product('gpu-8pin', 'GPU', {
    powerConsumption: 160,
    powerConnector: '1 x 8-pin',
  })
  const result3 = await evaluateCompatibility([gpu8Pin, psu8Pin])
  assert.ok(
    !result3.warnings.some((w) => w.includes('connector')),
    'Matching 8-pin GPU and PSU should be compatible without warnings',
  )

  // 4. GPU needing 3x 8-pin with PSU offering only 2x 8-pin -> Warning
  const gpu3x8Pin = product('gpu-3x8pin', 'GPU', {
    powerConsumption: 350,
    powerConnector: '3 x 8-pin',
  })
  const result4 = await evaluateCompatibility([gpu3x8Pin, psu8Pin])
  assert.ok(
    result4.warnings.some((w) => w.includes('3 đầu cấp nguồn PCIe 8-pin') && w.includes('2 đầu PCIe 8-pin')),
    'Should warn when PSU has fewer 8-pin cables than GPU requires',
  )

  // 5. Missing connector specifications on PSU -> Warning
  const psuNoConnectors = product('psu-no-conn', 'PSU', { wattage: 750 })
  const result5 = await evaluateCompatibility([gpu8Pin, psuNoConnectors])
  assert.ok(
    result5.warnings.some((w) => w.includes('đầu cấp nguồn giữa GPU và PSU')),
    'Missing PSU connectors should warn that compatibility cannot be verified',
  )
})

test('rejects ATX mainboard inside a Micro-ATX only case', async () => {
  const mbAtx = product('mb-atx', 'MAINBOARD', { socket: 'LGA1700', formFactor: 'ATX' })
  const caseMatx = product('case-matx', 'CASE', { motherboardSupport: 'Micro-ATX, Mini-ITX' })
  const result = await evaluateCompatibility([mbAtx, caseMatx])

  assert.equal(result.compatible, false)
  assert.ok(result.errors.some((e) => e.includes('ATX') && e.includes('không vừa')))
})

test('marks cooler without socket data as unverified and rejects mismatched cooler socket', async () => {
  const cpuAm5 = product('cpu-am5', 'CPU', { socket: 'AM5', tdp: 65 })
  const coolerMissingSocket = product('cooler-no-sock', 'COOLER', { height: 155 })
  const unverifiedRes = await evaluateCompatibility([cpuAm5, coolerMissingSocket])
  assert.equal(unverifiedRes.compatible, true)
  assert.ok(unverifiedRes.warnings.some((w) => w.includes('socket tản nhiệt CPU')))

  const coolerIntelOnly = product('cooler-lga1700', 'COOLER', { height: 155, socket: 'LGA1700' })
  const mismatchRes = await evaluateCompatibility([cpuAm5, coolerIntelOnly])
  assert.equal(mismatchRes.compatible, false)
  assert.ok(mismatchRes.errors.some((e) => e.includes('không hỗ trợ socket AM5')))
})

test('evaluates CPU and Mainboard power delivery by CPU TDP and chipset instead of blanket-banning H610', async () => {
  const { evaluateCpuMainboardPowerDelivery } = await import('./pc-builder.service')
  const i7K = { ...product('cpu-14700k', 'CPU', { socket: 'LGA1700', tdp: 125 }), name: 'Intel Core i7-14700K' }
  const i5NonK = { ...product('cpu-12400', 'CPU', { socket: 'LGA1700', tdp: 65 }), name: 'Intel Core i5-12400' }
  const h610 = { ...product('mb-h610', 'MAINBOARD', { socket: 'LGA1700', ramType: 'DDR4' }), name: 'MSI PRO H610M-E DDR4' }
  const b760 = { ...product('mb-b760', 'MAINBOARD', { socket: 'LGA1700', ramType: 'DDR4' }), name: 'MSI MAG B760M MORTAR' }

  assert.equal(evaluateCpuMainboardPowerDelivery(i7K, h610).status, 'incompatible')
  assert.equal(evaluateCpuMainboardPowerDelivery(i7K, b760).status, 'compatible')
  assert.equal(evaluateCpuMainboardPowerDelivery(i5NonK, h610).status, 'compatible')
})

test('marks readyForCart only when all required components are present, compatible, and in stock', async () => {
  const cpu = { ...product('cpu-1', 'CPU', { socket: 'AM5', tdp: 65 }, 5000000), name: 'AMD Ryzen 5 7600', stock: 5 }
  const mb = { ...product('mb-1', 'MAINBOARD', { socket: 'AM5', ramType: 'DDR5', formFactor: 'Micro-ATX', ramSlots: 4, maxRam: 128 }, 3500000), stock: 3 }
  const ram = { ...product('ram-1', 'RAM', { type: 'DDR5', modules: 2, capacity: 32 }, 2500000), stock: 4 }
  const storage = { ...product('ssd-1', 'STORAGE', {}, 1500000), stock: 6 }
  const psu = { ...product('psu-1', 'PSU', { wattage: 650 }, 1600000), stock: 4 }
  const pcCase = { ...product('case-1', 'CASE', { motherboardSupport: 'Micro-ATX, Mini-ITX' }, 1200000), stock: 2 }

  // Incomplete build (missing CASE, PSU, STORAGE, RAM)
  const incomplete = await evaluateCompatibility([cpu, mb])
  assert.equal(incomplete.compatible, true)
  assert.equal(incomplete.readyForCart, false)
  assert.deepEqual(incomplete.missingRequiredComponents, ['RAM', 'STORAGE', 'PSU', 'CASE'])

  // Complete, compatible, in-stock build
  const complete = await evaluateCompatibility([cpu, mb, ram, storage, psu, pcCase])
  assert.equal(complete.compatible, true)
  assert.equal(complete.readyForCart, true)
  assert.deepEqual(complete.missingRequiredComponents, [])
  assert.deepEqual(complete.outOfStockIds, [])

  // Out of stock component blocks readyForCart
  const outOfStockCase = { ...pcCase, stock: 0 }
  const oosResult = await evaluateCompatibility([cpu, mb, ram, storage, psu, outOfStockCase])
  assert.equal(oosResult.compatible, true)
  assert.equal(oosResult.readyForCart, false)
  assert.deepEqual(oosResult.outOfStockIds, ['case-1'])

  // CPU without iGPU requires discrete GPU for readyForCart
  const cpuNoIgpu = { ...product('cpu-f', 'CPU', { socket: 'LGA1700', tdp: 65 }, 4000000), name: 'Intel Core i5-12400F', stock: 5 }
  const mbIntel = { ...product('mb-lga', 'MAINBOARD', { socket: 'LGA1700', ramType: 'DDR5', formFactor: 'Micro-ATX', ramSlots: 4, maxRam: 128 }, 3200000), stock: 3 }
  const missingGpuResult = await evaluateCompatibility([cpuNoIgpu, mbIntel, ram, storage, psu, pcCase])
  assert.equal(missingGpuResult.readyForCart, false)
  assert.ok(missingGpuResult.missingRequiredComponents.includes('GPU'))
})

after(() => {
  if (originalDatabaseUrl === undefined) {
    delete process.env.DATABASE_URL
  } else {
    process.env.DATABASE_URL = originalDatabaseUrl
  }
})
