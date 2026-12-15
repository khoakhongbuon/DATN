import type { ProductSpecification } from '@prisma/client'
import prisma from '../config/prisma'

export type ComponentType = 'CPU' | 'MAINBOARD' | 'RAM' | 'GPU' | 'STORAGE' | 'PSU' | 'CASE' | 'COOLER'

export type CompatibilitySpecification = Partial<ProductSpecification> & {
  id: string
  productId: string
}

export type CompatibilityCandidate = {
  id: string
  name: string
  price: number
  salePrice: number | null
  stock?: number
  isActive?: boolean
  category?: { id: string; name: string; slug: string } | null
  brand?: { id: string; name: string; slug: string } | null
  specifications?: CompatibilitySpecification[]
}

export type CompatibilityResult = {
  compatible: boolean
  readyForCart: boolean
  missingRequiredComponents: ComponentType[]
  outOfStockIds: string[]
  components: Array<{
    id: string
    name: string
    type: ComponentType
    price: number
    salePrice: number | null
    unitPrice: number
    stock?: number
    category?: { id: string; name: string; slug: string } | null
    brand?: { id: string; name: string; slug: string } | null
    specifications: Record<string, unknown>
  }>
  totalPrice: number
  estimatedPower: number
  recommendedPSU: number
  warnings: string[]
  errors: string[]
  summary: {
    selectedComponents: number
    types: string[]
  }
}

function serviceError(status: number, message: string): never {
  throw { status, message }
}

function normalizeText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = value.trim()
  return cleaned.length > 0 ? cleaned : undefined
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function parseComparableText(value: unknown): string {
  return normalizeText(value)?.toLowerCase().replace(/\s+/g, '') ?? ''
}

function extractSpec(product: any, key: string): unknown {
  const spec = product?.specifications?.find((item: any) => item && key in item)
  if (spec) return spec[key]
  return undefined
}

function resolveComponentType(product: any): ComponentType {
  const direct = normalizeText(extractSpec(product, 'productType'))?.toUpperCase()
  if (direct && ['CPU', 'MAINBOARD', 'RAM', 'GPU', 'STORAGE', 'PSU', 'CASE', 'COOLER'].includes(direct)) {
    return direct as ComponentType
  }

  const categorySlug = normalizeText(product?.category?.slug)?.toLowerCase() ?? ''
  if (categorySlug === 'cpu-cooler' || categorySlug === 'cooler' || categorySlug === 'cooling') return 'COOLER'
  if (categorySlug === 'cpu' || categorySlug === 'processor') return 'CPU'
  if (categorySlug === 'mainboard' || categorySlug === 'motherboard') return 'MAINBOARD'
  if (categorySlug === 'ram' || categorySlug === 'memory') return 'RAM'
  if (categorySlug === 'gpu' || categorySlug === 'vga' || categorySlug === 'graphics-card') return 'GPU'
  if (['ssd', 'hdd', 'storage', 'o-cung'].includes(categorySlug)) return 'STORAGE'
  if (categorySlug === 'psu' || categorySlug === 'power-supply' || categorySlug === 'nguon') return 'PSU'
  if (categorySlug === 'case' || categorySlug === 'chassis' || categorySlug === 'vo-case') return 'CASE'

  const categoryName = normalizeText(product?.category?.name)?.toLowerCase() ?? ''
  const productName = normalizeText(product?.name)?.toLowerCase() ?? ''
  const haystack = `${categoryName} ${categorySlug} ${productName}`

  // Ưu tiên kiểm tra cooler trước cpu để tránh slug hoặc tên chứa 'cpu-cooler' / 'cpu cooler' bị nhận nhầm thành CPU
  if (
    haystack.includes('cooler') ||
    haystack.includes('heatsink') ||
    haystack.includes('tản nhiệt') ||
    haystack.includes('tan nhiet') ||
    haystack.includes('aio') ||
    haystack.includes('cooling') ||
    haystack.includes('fan')
  ) {
    return 'COOLER'
  }

  if (
    haystack.includes('cpu') ||
    haystack.includes('processor') ||
    haystack.includes('core i') ||
    haystack.includes('ryzen')
  ) {
    return 'CPU'
  }

  if (haystack.includes('mainboard') || haystack.includes('motherboard') || haystack.includes('bo mạch')) return 'MAINBOARD'
  if (haystack.includes('ram') || haystack.includes('memory') || haystack.includes('ddr4') || haystack.includes('ddr5')) return 'RAM'
  if (haystack.includes('gpu') || haystack.includes('graphics') || haystack.includes('geforce') || haystack.includes('radeon') || haystack.includes('rtx') || haystack.includes('gtx') || haystack.includes('vga')) return 'GPU'
  if (haystack.includes('ssd') || haystack.includes('hdd') || haystack.includes('storage') || haystack.includes('nvme') || haystack.includes('ổ cứng')) return 'STORAGE'
  if (haystack.includes('psu') || haystack.includes('power supply') || haystack.includes('nguồn')) return 'PSU'
  if (haystack.includes('case') || haystack.includes('chassis') || haystack.includes('vỏ')) return 'CASE'

  return 'STORAGE'
}

function getComponentPrice(product: any): number {
  const unitPrice = product?.salePrice ?? product?.price ?? 0
  return Number.isFinite(unitPrice) ? Number(unitPrice) : 0
}

export type ParsedGpuConnectors = {
  raw: string
  isKnown: boolean
  requires16Pin: boolean
  count16Pin: number
  count8Pin: number
  count6Pin: number
}

export type ParsedPsuConnectors = {
  raw: string
  isKnown: boolean
  has16Pin: boolean
  count16Pin: number
  pcie8PinCount: number
  pcie6PinCount: number
  totalPcieCount: number
}

export function parseGpuPowerConnector(rawText?: string): ParsedGpuConnectors {
  if (!rawText || !rawText.trim()) {
    return { raw: '', isKnown: false, requires16Pin: false, count16Pin: 0, count8Pin: 0, count6Pin: 0 }
  }
  const text = rawText.toLowerCase().trim()
  const has16Pin = text.includes('16-pin') || text.includes('16 pin') || text.includes('12vhpwr') || text.includes('12v-2x6')

  let count16Pin = 0
  if (has16Pin) {
    const match16 = text.match(/(\d+)\s*x\s*(?:16[\s-]*pin|12vhpwr|12v-2x6)/)
    count16Pin = match16 ? parseInt(match16[1], 10) : 1
  }

  let count8Pin = 0
  const match8 = text.match(/(\d+)\s*x\s*8[\s-]*pin/)
  if (match8) {
    count8Pin = parseInt(match8[1], 10)
  } else if (!has16Pin && text.includes('8-pin')) {
    count8Pin = 1
  }

  let count6Pin = 0
  const match6 = text.match(/(\d+)\s*x\s*6[\s-]*pin/)
  if (match6) {
    count6Pin = parseInt(match6[1], 10)
  } else if (!has16Pin && text.includes('6-pin')) {
    count6Pin = 1
  }

  const isKnown = has16Pin || count8Pin > 0 || count6Pin > 0
  return {
    raw: rawText,
    isKnown,
    requires16Pin: has16Pin,
    count16Pin,
    count8Pin,
    count6Pin,
  }
}

export function parsePsuConnectors(rawText?: string): ParsedPsuConnectors {
  if (!rawText || !rawText.trim()) {
    return { raw: '', isKnown: false, has16Pin: false, count16Pin: 0, pcie8PinCount: 0, pcie6PinCount: 0, totalPcieCount: 0 }
  }
  const text = rawText.toLowerCase().trim()
  const has16Pin = text.includes('16-pin') || text.includes('16 pin') || text.includes('12vhpwr') || text.includes('12v-2x6')
  let count16Pin = 0
  if (has16Pin) {
    const match16 = text.match(/(\d+)\s*x\s*(?:16[\s-]*pin|12vhpwr|12v-2x6)/)
    count16Pin = match16 ? parseInt(match16[1], 10) : 1
  }

  const segments = text.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)
  let pcie8PinCount = 0
  let pcie6PinCount = 0
  const eightPinMatches: number[] = []

  for (const seg of segments) {
    if (seg.includes('24-pin') || seg.includes('sata') || seg.includes('molex')) continue

    if (seg.includes('pcie') || seg.includes('pci-e') || seg.includes('vga') || seg.includes('gpu')) {
      const match8 = seg.match(/(\d+)\s*x\s*(?:8|6\+2)[\s-]*pin/)
      if (match8) {
        pcie8PinCount += parseInt(match8[1], 10)
      } else if (seg.includes('8-pin') || seg.includes('6+2-pin')) {
        pcie8PinCount += 1
      }
      const match6 = seg.match(/(\d+)\s*x\s*6[\s-]*pin/)
      if (match6) {
        pcie6PinCount += parseInt(match6[1], 10)
      }
      continue
    }

    if (seg.includes('6+2') || seg.includes('6+2-pin')) {
      const match = seg.match(/(\d+)\s*x\s*6\+2[\s-]*pin/)
      pcie8PinCount += match ? parseInt(match[1], 10) : 1
      continue
    }

    if (seg.includes('8-pin')) {
      const match = seg.match(/(\d+)\s*x\s*8[\s-]*pin/)
      const count = match ? parseInt(match[1], 10) : 1
      eightPinMatches.push(count)
    }
  }

  if (pcie8PinCount === 0 && eightPinMatches.length > 0) {
    if (eightPinMatches.length === 1) {
      pcie8PinCount = eightPinMatches[0]
    } else {
      for (let i = 1; i < eightPinMatches.length; i++) {
        pcie8PinCount += eightPinMatches[i]
      }
    }
  }

  const isKnown = has16Pin || pcie8PinCount > 0 || pcie6PinCount > 0
  return {
    raw: rawText,
    isKnown,
    has16Pin,
    count16Pin,
    pcie8PinCount,
    pcie6PinCount,
    totalPcieCount: pcie8PinCount + pcie6PinCount,
  }
}

export function evaluateGpuPsuConnectors(gpuPowerConnector?: string, psuConnectors?: string): string[] {
  const warnings: string[] = []
  const gpu = parseGpuPowerConnector(gpuPowerConnector)
  const psu = parsePsuConnectors(psuConnectors)

  if (!gpu.isKnown || !psu.isKnown) {
    warnings.push('Chưa thể xác minh đầy đủ khả năng tương thích đầu cấp nguồn giữa GPU và PSU do thiếu dữ liệu thông số.')
    return warnings
  }

  if (gpu.requires16Pin) {
    if (!psu.has16Pin) {
      warnings.push(
        'GPU yêu cầu đầu cấp nguồn 16-pin (12VHPWR), nhưng PSU không có cáp 16-pin tương ứng; cần dùng adapter (ví dụ nhiều đầu PCIe 8-pin sang 16-pin) hoặc PSU chuẩn ATX 3.0 / PCIe 5.0.',
      )
    }
    return warnings
  }

  if (gpu.count8Pin > 0) {
    if (psu.pcie8PinCount < gpu.count8Pin) {
      warnings.push(
        `GPU cần ${gpu.count8Pin} đầu cấp nguồn PCIe 8-pin, nhưng PSU chỉ có ${psu.pcie8PinCount} đầu PCIe 8-pin.`,
      )
    }
  }

  return warnings
}

function getSingleSpec(product: any, field: string): unknown {
  return extractSpec(product, field)
}

function parseFormFactorTokens(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .split(/[,;/|]+/)
    .map((part) => part.trim().toLowerCase().replace(/\s+/g, ''))
    .filter(Boolean)
    .map((token) => {
      if (token === 'matx' || token === 'microatx' || token === 'u-atx' || token === 'uatx') return 'micro-atx'
      if (token === 'itx' || token === 'miniitx') return 'mini-itx'
      if (token === 'eatx') return 'e-atx'
      return token
    })
}

export function extractMainboardChipset(mainboard: CompatibilityCandidate | undefined): string | undefined {
  if (!mainboard) return undefined
  const specChipset = normalizeText(getSingleSpec(mainboard, 'chipset'))
  if (specChipset) return specChipset.toUpperCase()
  const match = mainboard.name.match(/\b([ABHXZ]\d{3}M?)\b/i)
  if (!match) return undefined
  return match[1].toUpperCase().replace(/M$/, '')
}

export function cpuHasIntegratedGraphics(cpu: CompatibilityCandidate | undefined): boolean | undefined {
  if (!cpu) return undefined
  for (const spec of cpu.specifications ?? []) {
    const extra = spec?.extra
    if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
      const record = extra as Record<string, unknown>
      if (typeof record.hasIgpu === 'boolean') return record.hasIgpu
      if (typeof record.integratedGraphics === 'boolean') return record.integratedGraphics
    }
  }
  const name = cpu.name
  if (/\b(?:i[3579]|core\s+ultra\s+\d)\s*-?\d{4,5}[a-z]*f\b/i.test(name)) return false
  if (/\bryzen\s+[3579]\s+(?:[1-5]\d{3}[a-z0-9]*|7400f|7500f)\b/i.test(name) && !/\b\d{4}g[te]?\b/i.test(name)) {
    return false
  }
  if (/\b(?:i[3579]|core\s+ultra\s+\d|ryzen\s+[3579])\b/i.test(name)) return true
  return undefined
}

const ENTRY_CHIPSETS = new Set(['H410', 'H510', 'H610', 'A320', 'A520'])

export function evaluateCpuMainboardPowerDelivery(
  cpu: CompatibilityCandidate | undefined,
  mainboard: CompatibilityCandidate | undefined,
): { status: 'compatible' | 'unverified' | 'incompatible'; reason?: string } {
  if (!cpu || !mainboard) return { status: 'compatible' }
  const cpuTdp = getNumericSpecification(cpu, 'tdp')
  const maxCpuTdp = getNumericExtra(mainboard, ['maxCpuTdpW', 'vrmMaxTdpW'])
  if (typeof cpuTdp === 'number' && typeof maxCpuTdp === 'number' && cpuTdp > maxCpuTdp) {
    return {
      status: 'incompatible',
      reason: `Mainboard (${mainboard.name}) hỗ trợ tối đa TDP ${maxCpuTdp} W, thấp hơn mức TDP ${cpuTdp} W của ${cpu.name}.`,
    }
  }

  const chipset = extractMainboardChipset(mainboard)
  if (!chipset) {
    return {
      status: 'unverified',
      reason: `Chưa rõ chipset/VRM của mainboard ${mainboard.name} để xác minh khả năng cấp điện cho ${cpu.name}.`,
    }
  }

  const isHighPowerCpu =
    (typeof cpuTdp === 'number' && cpuTdp >= 105)
    || /\b(?:i[79]-?\d{4,5}k[fs]?|ryzen\s+9)\b/i.test(cpu.name)

  if (ENTRY_CHIPSETS.has(chipset) && isHighPowerCpu) {
    return {
      status: 'incompatible',
      reason: `Mainboard chipset ${chipset} (${mainboard.name}) có thiết kế VRM cơ bản, không phù hợp vận hành ổn định CPU công suất cao ${cpu.name}.`,
    }
  }

  return { status: 'compatible' }
}

function compareSocket(cpuValue: string | undefined, mbValue: string | undefined): boolean {
  if (!cpuValue || !mbValue) return true
  return parseComparableText(cpuValue) === parseComparableText(mbValue)
}

function compareRamType(mainboardValue: string | undefined, ramValue: string | undefined): boolean {
  if (!mainboardValue || !ramValue) return true
  return parseComparableText(mainboardValue) === parseComparableText(ramValue)
}

function parsePcieVersion(value: string | undefined): number | undefined {
  if (!value) return undefined
  const match = value.toLowerCase().match(/(\d+(?:\.\d+)?)/)
  if (!match) return undefined
  return Number(match[1])
}

const CPU_POWER_FALLBACKS = [
  { pattern: /ryzen\s+7\s+7800x3d/i, tdpWatts: 120 },
]
const UNKNOWN_CPU_POWER_FALLBACK_WATTS = 300
const UNKNOWN_GPU_POWER_FALLBACK_WATTS = 600
const MOTHERBOARD_POWER_WATTS = 50
const RAM_MODULE_POWER_WATTS = 5
const SSD_POWER_WATTS = 5
const NVME_POWER_WATTS = 8
const HDD_POWER_WATTS = 10
const AIR_COOLER_POWER_WATTS = 5
const AIO_POWER_WATTS = 15
const CASE_FAN_POWER_WATTS = 3
const DEFAULT_CASE_FAN_POWER_WATTS = 10
const DEFAULT_RAM_POWER_WATTS = 10
const DEFAULT_STORAGE_POWER_WATTS = 8
const PSU_DESIGN_MARGIN_RATIO = 1.3
const STANDARD_PSU_WATTAGES = [450, 500, 550, 600, 650, 700, 750, 800, 850, 900, 1000, 1200, 1300, 1500, 1600, 2000]
const NVIDIA_POWER_REFERENCES = [
  { pattern: /rtx\s*5090\b/i, gpuWatts: 575, systemWatts: 1000 },
  { pattern: /rtx\s*5080\b/i, gpuWatts: 360, systemWatts: 850 },
  { pattern: /rtx\s*5070\s*ti\b/i, gpuWatts: 300, systemWatts: 750 },
  { pattern: /rtx\s*5070\b/i, gpuWatts: 250, systemWatts: 650 },
  { pattern: /rtx\s*5060\s*ti\b/i, gpuWatts: 180, systemWatts: 600 },
  { pattern: /rtx\s*5060\b/i, gpuWatts: 145, systemWatts: 550 },
  { pattern: /rtx\s*5050\b/i, gpuWatts: 130, systemWatts: 550 },
]

function getNumericSpecification(product: any, field: string): number | undefined {
  for (const specification of product?.specifications ?? []) {
    const value = asNumber(specification?.[field])
    if (value !== undefined && value >= 0) return value
  }
  return undefined
}

function getNumericExtra(product: any, fields: string[]): number | undefined {
  for (const specification of product?.specifications ?? []) {
    const extra = specification?.extra
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) continue
    for (const field of fields) {
      const value = asNumber((extra as Record<string, unknown>)[field])
      if (value !== undefined && value >= 0) return value
    }
  }
  return undefined
}

function getCpuPowerEstimate(cpu: CompatibilityCandidate | undefined, warnings: string[]): number {
  if (!cpu) return 0

  const packagePower = getNumericExtra(cpu, [
    'cpuPackagePowerW', 'packagePowerW', 'maximumPackagePowerW', 'maxPackagePowerW',
    'pptW', 'maximumTurboPowerW', 'maxTurboPowerW', 'pl2W',
  ])
  if (packagePower !== undefined && packagePower > 0) return packagePower

  const tdp = getNumericSpecification(cpu, 'tdp')
  if (tdp !== undefined && tdp > 0) {
    warnings.push(`CPU đang dùng TDP ${tdp} W làm mức tham chiếu; catalog chưa có dữ liệu công suất package tối đa.`)
    return tdp
  }

  const modelFallback = CPU_POWER_FALLBACKS.find(({ pattern }) => pattern.test(cpu.name))
  if (modelFallback) {
    warnings.push(`Catalog thiếu dữ liệu công suất CPU; đang dùng mức TDP ${modelFallback.tdpWatts} W do hãng công bố cho model này. Đây không phải công suất package tối đa.`)
    return modelFallback.tdpWatts
  }

  warnings.push(`Chưa có dữ liệu công suất CPU; hệ thống dùng allowance ước tính ${UNKNOWN_CPU_POWER_FALLBACK_WATTS} W, không phải thông số do hãng công bố.`)
  return UNKNOWN_CPU_POWER_FALLBACK_WATTS
}

function getGpuPowerReference(gpu: CompatibilityCandidate | undefined) {
  if (!gpu) return undefined
  return NVIDIA_POWER_REFERENCES.find(({ pattern }) => pattern.test(gpu.name))
}

function getGpuPowerEstimate(
  gpu: CompatibilityCandidate | undefined,
  reference: ReturnType<typeof getGpuPowerReference>,
  warnings: string[],
): number {
  if (!gpu) return 0

  const boardPower = getNumericSpecification(gpu, 'powerConsumption')
    ?? getNumericExtra(gpu, ['totalGraphicsPowerW', 'gpuBoardPowerW', 'boardPowerW', 'tgpW', 'tbpW'])
  if (boardPower !== undefined && boardPower > 0) return boardPower

  if (reference) {
    warnings.push(`Catalog thiếu dữ liệu công suất GPU; đang dùng TGP tham chiếu NVIDIA ${reference.gpuWatts} W.`)
    return reference.gpuWatts
  }

  warnings.push(`Chưa có dữ liệu công suất GPU; hệ thống dùng allowance ước tính ${UNKNOWN_GPU_POWER_FALLBACK_WATTS} W, không phải thông số do hãng công bố.`)
  return UNKNOWN_GPU_POWER_FALLBACK_WATTS
}

function estimateOtherComponentPower(selected: CompatibilityCandidate[]): number {
  const components = selected.map((product) => ({ product, type: resolveComponentType(product) }))
  const mainboards = components.filter(({ type }) => type === 'MAINBOARD').map(({ product }) => product)
  const ram = components.filter(({ type }) => type === 'RAM').map(({ product }) => product)
  const storage = components.filter(({ type }) => type === 'STORAGE').map(({ product }) => product)
  const coolers = components.filter(({ type }) => type === 'COOLER').map(({ product }) => product)
  const cases = components.filter(({ type }) => type === 'CASE').map(({ product }) => product)

  const motherboardPower = mainboards.length > 0
    ? mainboards.reduce((sum, board) => sum + (getNumericExtra(board, ['powerDrawW', 'estimatedPowerW']) ?? MOTHERBOARD_POWER_WATTS), 0)
    : MOTHERBOARD_POWER_WATTS
  const ramPower = ram.length > 0
    ? ram.reduce((sum, module) => {
      const power = getNumericExtra(module, ['powerDrawW', 'estimatedPowerW'])
      const moduleCount = Math.max(1, getNumericSpecification(module, 'modules') ?? 1)
      return sum + (power ?? moduleCount * RAM_MODULE_POWER_WATTS)
    }, 0)
    : DEFAULT_RAM_POWER_WATTS
  const storagePower = storage.length > 0
    ? storage.reduce((sum, drive) => {
      const power = getNumericExtra(drive, ['powerDrawW', 'estimatedPowerW'])
      if (power !== undefined) return sum + power

      const interfaceType = normalizeText(getSingleSpec(drive, 'storageInterface'))?.toLowerCase() ?? ''
      const driveName = drive.name.toLowerCase()
      const isHardDrive = (getNumericSpecification(drive, 'rpm') ?? 0) > 0 || /\bhdd\b|hard drive/.test(driveName)
      if (isHardDrive) return sum + HDD_POWER_WATTS
      return sum + (interfaceType.includes('nvme') ? NVME_POWER_WATTS : SSD_POWER_WATTS)
    }, 0)
    : DEFAULT_STORAGE_POWER_WATTS
  const coolerPower = coolers.length > 0
    ? coolers.reduce((sum, cooler) => {
      const power = getNumericExtra(cooler, ['powerDrawW', 'estimatedPowerW'])
      if (power !== undefined) return sum + power
      return sum + (/\baio\b|liquid|water cooling|pump/i.test(cooler.name) ? AIO_POWER_WATTS : AIR_COOLER_POWER_WATTS)
    }, 0)
    : AIR_COOLER_POWER_WATTS
  const caseFanPower = cases.length > 0
    ? cases.reduce((sum, caseProduct) => {
      const fanCount = getNumericExtra(caseProduct, ['caseFanCount', 'fanCount'])
      return sum + (fanCount === undefined
        ? DEFAULT_CASE_FAN_POWER_WATTS
        : Math.min(fanCount, 20) * CASE_FAN_POWER_WATTS)
    }, 0)
    : DEFAULT_CASE_FAN_POWER_WATTS

  return motherboardPower + ramPower + storagePower + coolerPower + caseFanPower
}

function roundUpToStandardPsu(watts: number): number {
  return STANDARD_PSU_WATTAGES.find((standardWattage) => standardWattage >= watts)
    ?? Math.ceil(watts / 100) * 100
}

function calculateRecommendedPsu(
  estimatedPower: number,
  vendorMinimumSystemPower: number,
): number {
  if (estimatedPower <= 0) return 0

  const designPower = Math.ceil(estimatedPower * PSU_DESIGN_MARGIN_RATIO)
  const sizingPower = Math.max(designPower, vendorMinimumSystemPower)
  return roundUpToStandardPsu(sizingPower)
}

export function evaluateCompatibility(selected: CompatibilityCandidate[]): CompatibilityResult {
  const components = selected.map((product) => {
    const type = resolveComponentType(product)
    const unitPrice = getComponentPrice(product)
    const specifications: Record<string, unknown> = {}
    for (const spec of product.specifications ?? []) {
      for (const [key, value] of Object.entries(spec)) {
        if (key !== 'id' && key !== 'productId') {
          specifications[key] = value
        }
      }
    }
    return {
      id: product.id,
      name: product.name,
      type,
      price: product.price,
      salePrice: product.salePrice,
      unitPrice,
      category: product.category,
      brand: product.brand,
      specifications,
    }
  })

  components.forEach((component) => {
    if (!component.specifications || Object.keys(component.specifications).length === 0) {
      component.specifications = {}
    }
  })

  const warnings: string[] = []
  const errors: string[] = []

  for (const component of components) {
    if (Object.keys(component.specifications).length === 0) {
      warnings.push(`${component.name}: chưa có dữ liệu thông số để kiểm tra tương thích.`)
    }
  }

  const cpu = selected.find((product) => resolveComponentType(product) === 'CPU')
  const mainboard = selected.find((product) => resolveComponentType(product) === 'MAINBOARD')
  const ramProducts = selected.filter((product) => resolveComponentType(product) === 'RAM')
  const gpu = selected.find((product) => resolveComponentType(product) === 'GPU')
  const caseProduct = selected.find((product) => resolveComponentType(product) === 'CASE')
  const cooler = selected.find((product) => resolveComponentType(product) === 'COOLER')
  const psu = selected.find((product) => resolveComponentType(product) === 'PSU')
  const storageProducts = selected.filter((product) => resolveComponentType(product) === 'STORAGE')

  if (cpu && mainboard) {
    const cpuSocket = normalizeText(getSingleSpec(cpu, 'socket'))
    const mbSocket = normalizeText(getSingleSpec(mainboard, 'socket'))
    if (!compareSocket(cpuSocket, mbSocket)) {
      errors.push(`Socket CPU (${cpuSocket ?? 'chưa rõ'}) không tương thích với socket mainboard (${mbSocket ?? 'chưa rõ'}).`)
    }

    const powerDelivery = evaluateCpuMainboardPowerDelivery(cpu, mainboard)
    if (powerDelivery.status === 'incompatible' && powerDelivery.reason) {
      warnings.push(powerDelivery.reason)
    } else if (powerDelivery.status === 'unverified' && powerDelivery.reason) {
      warnings.push(powerDelivery.reason)
    }
  }

  if (mainboard && caseProduct) {
    const boardForm = parseFormFactorTokens(normalizeText(getSingleSpec(mainboard, 'formFactor')))[0]
    const caseSupport = parseFormFactorTokens(normalizeText(getSingleSpec(caseProduct, 'motherboardSupport')))
    if (boardForm && caseSupport.length > 0 && !caseSupport.includes(boardForm)) {
      errors.push(`Mainboard chuẩn ${normalizeText(getSingleSpec(mainboard, 'formFactor'))} không vừa với case (${normalizeText(getSingleSpec(caseProduct, 'motherboardSupport'))}).`)
    } else if (!boardForm || caseSupport.length === 0) {
      warnings.push('Chưa thể xác minh kích thước formFactor giữa mainboard và case do thiếu thông số.')
    }
  }

  if (mainboard && ramProducts.length > 0) {
    const mainboardRamType = normalizeText(getSingleSpec(mainboard, 'ramType'))
    const ramTypes = ramProducts.map((ram) => normalizeText(getSingleSpec(ram, 'type')))
    if (mainboardRamType && ramTypes.some((ramType) => ramType && parseComparableText(ramType) !== parseComparableText(mainboardRamType))) {
      errors.push(`Loại RAM của mainboard (${mainboardRamType}) không tương thích với RAM đã chọn.`)
    }

    const mainboardRamSlots = asNumber(getSingleSpec(mainboard, 'ramSlots'))
    const ramModuleCount = ramProducts.reduce((sum, ram) => sum + (asNumber(getSingleSpec(ram, 'modules')) ?? 1), 0)
    if (typeof mainboardRamSlots === 'number' && ramModuleCount > mainboardRamSlots) {
      errors.push(`Số module RAM đã chọn (${ramModuleCount}) vượt quá số khe RAM của mainboard (${mainboardRamSlots}).`)
    }

    const mainboardMaxRam = asNumber(getSingleSpec(mainboard, 'maxRam'))
    const totalRamCapacity = ramProducts.reduce((sum, ram) => sum + (asNumber(getSingleSpec(ram, 'capacity')) ?? 0), 0)
    if (typeof mainboardMaxRam === 'number' && totalRamCapacity > mainboardMaxRam) {
      errors.push(`Tổng dung lượng RAM (${totalRamCapacity} GB) vượt quá mức tối đa mainboard hỗ trợ (${mainboardMaxRam} GB).`)
    }
  }

  if (gpu && caseProduct) {
    const gpuLength = asNumber(getSingleSpec(gpu, 'length'))
    const caseGpuClearance = asNumber(getSingleSpec(caseProduct, 'gpuClearance'))
    if (typeof gpuLength === 'number' && typeof caseGpuClearance === 'number' && gpuLength > caseGpuClearance) {
      errors.push(`GPU dài ${gpuLength} mm, vượt quá khoảng trống GPU của case (${caseGpuClearance} mm).`)
    }
  }

  if (cooler && caseProduct) {
    const coolerHeight = asNumber(getSingleSpec(cooler, 'height'))
    const caseCoolerClearance = asNumber(getSingleSpec(caseProduct, 'cpuCoolerClearance'))
    if (typeof coolerHeight === 'number' && typeof caseCoolerClearance === 'number' && coolerHeight > caseCoolerClearance) {
      errors.push(`Tản nhiệt CPU cao ${coolerHeight} mm, vượt quá khoảng trống tản nhiệt của case (${caseCoolerClearance} mm).`)
    }
  }

  if (cooler) {
    const coolerSocketRaw = normalizeText(getSingleSpec(cooler, 'socket'))
      ?? normalizeText(getSingleSpec(cooler, 'motherboardSupport'))
    const targetSocket = normalizeText(getSingleSpec(cpu, 'socket'))
      ?? normalizeText(getSingleSpec(mainboard, 'socket'))
    if (!coolerSocketRaw) {
      warnings.push('Chưa thể xác minh socket tản nhiệt CPU do thiếu dữ liệu hỗ trợ socket của tản nhiệt.')
    } else if (targetSocket) {
      const supported = coolerSocketRaw
        .split(/[,;/|]+/)
        .map((s) => parseComparableText(s))
        .filter(Boolean)
      if (supported.length > 0 && !supported.includes(parseComparableText(targetSocket))) {
        errors.push(`Tản nhiệt CPU (${coolerSocketRaw}) không hỗ trợ socket ${targetSocket}.`)
      }
    }
  }

  if (cpu && !gpu && cpuHasIntegratedGraphics(cpu) === false) {
    warnings.push(`CPU ${cpu.name} không có đồ họa tích hợp (iGPU) và cấu hình chưa có GPU rời.`)
  }

  const cpuPower = getCpuPowerEstimate(cpu, warnings)
  const gpuReference = getGpuPowerReference(gpu)
  const gpuPower = getGpuPowerEstimate(gpu, gpuReference, warnings)
  const otherComponentPower = selected.length > 0 ? estimateOtherComponentPower(selected) : 0
  const estimatedPower = Math.max(0, Math.ceil(cpuPower + gpuPower + otherComponentPower))
  if (selected.length > 0) {
    warnings.push('Công suất hệ thống là mức ước tính; một số linh kiện đang dùng giá trị dự phòng do thiếu dữ liệu theo model. Công suất thực tế thay đổi theo tải sử dụng.')
  }
  const vendorMinimumSystemPower = Math.max(
    getNumericExtra(gpu, ['recommendedSystemPowerW', 'minimumSystemPowerW']) ?? 0,
    gpuReference?.systemWatts ?? 0,
  )
  const designPower = Math.ceil(estimatedPower * PSU_DESIGN_MARGIN_RATIO)
  const recommendedPSU = calculateRecommendedPsu(estimatedPower, vendorMinimumSystemPower)
  if (selected.length > 0) {
    warnings.push(`Công suất thiết kế sau dự phòng 30%: ${designPower} W.`)
    if (vendorMinimumSystemPower > 0) {
      warnings.push(`Mức tối thiểu do NVIDIA khuyến nghị: ${vendorMinimumSystemPower} W.`)
    }
  }

  if (psu) {
    const psuWattage = getNumericSpecification(psu, 'wattage')
    if (typeof psuWattage === 'number') {
      if (psuWattage < recommendedPSU) {
        const diff = recommendedPSU - psuWattage
        if (diff > 120) {
          errors.push(`Công suất PSU (${psuWattage} W) thấp hơn mức khuyến nghị (${recommendedPSU} W).`)
        } else {
          warnings.push(`Công suất PSU (${psuWattage} W) hơi thấp hơn mức khuyến nghị (${recommendedPSU} W); nên cân nhắc PSU công suất cao hơn.`)
        }
      }
    } else {
      warnings.push('Chưa có dữ liệu công suất PSU; không thể xác minh đầy đủ mức nguồn khuyến nghị.')
    }
  } else if (estimatedPower > 0) {
    warnings.push('Chưa chọn PSU; mức công suất khuyến nghị được tính theo các linh kiện hiện có.')
  }

  const gpuPowerConnector = normalizeText(getSingleSpec(gpu, 'powerConnector'))
  const psuConnectors = normalizeText(getSingleSpec(psu, 'connectors'))
  if (gpu && psu) {
    const connectorWarnings = evaluateGpuPsuConnectors(gpuPowerConnector, psuConnectors)
    warnings.push(...connectorWarnings)
  }

  if (mainboard && gpu) {
    const boardPcie = parsePcieVersion(normalizeText(getSingleSpec(mainboard, 'pcieVersion')))
    const gpuInterface = parsePcieVersion(normalizeText(getSingleSpec(gpu, 'interface')))
    if (typeof boardPcie === 'number' && typeof gpuInterface === 'number' && boardPcie !== gpuInterface) {
      warnings.push(`Mainboard dùng PCIe ${boardPcie}.0, khác thế hệ với GPU (PCIe ${gpuInterface}.0). PCIe thường tương thích ngược, nhưng nên xác minh theo thiết bị cụ thể.`)
    }
  }

  if (selected.length === 0) {
    warnings.push('Chưa có linh kiện nào được chọn.')
  }

  const types = Array.from(new Set(components.map((component) => component.type)))
  const baseRequired: ComponentType[] = ['CPU', 'MAINBOARD', 'RAM', 'STORAGE', 'PSU', 'CASE']
  const missingRequiredComponents = baseRequired.filter((role) => !types.includes(role))
  if (cpu && !gpu && cpuHasIntegratedGraphics(cpu) === false && !missingRequiredComponents.includes('GPU')) {
    missingRequiredComponents.push('GPU')
  }

  const outOfStockIds = selected
    .filter((product) => typeof product.stock === 'number' && product.stock <= 0)
    .map((product) => product.id)

  if (outOfStockIds.length > 0) {
    const outOfStockNames = selected
      .filter((product) => outOfStockIds.includes(product.id))
      .map((product) => product.name)
      .join(', ')
    warnings.push(`Sản phẩm đã hết hàng: ${outOfStockNames}.`)
  }

  const readyForCart =
    selected.length > 0 &&
    errors.length === 0 &&
    missingRequiredComponents.length === 0 &&
    outOfStockIds.length === 0

  const result: CompatibilityResult = {
    compatible: errors.length === 0,
    readyForCart,
    missingRequiredComponents,
    outOfStockIds,
    components: components.map((component) => {
      const source = selected.find((item) => item.id === component.id)
      return {
        id: component.id,
        name: component.name,
        type: component.type,
        price: component.price,
        salePrice: component.salePrice,
        unitPrice: component.unitPrice,
        ...(typeof source?.stock === 'number' ? { stock: source.stock } : {}),
        category: component.category,
        brand: component.brand,
        specifications: component.specifications,
      }
    }),
    totalPrice: components.reduce((sum, component) => sum + component.unitPrice, 0),
    estimatedPower,
    recommendedPSU,
    warnings,
    errors,
    summary: {
      selectedComponents: selected.length,
      types,
    },
  }

  return result
}

export async function checkCompatibility(configuration: { productIds: unknown }): Promise<CompatibilityResult> {
  const ids = configuration?.productIds
  if (!Array.isArray(ids)) {
    serviceError(400, 'Danh sách mã sản phẩm không hợp lệ.')
  }

  if (ids.length === 0) {
    serviceError(400, 'Vui lòng chọn ít nhất một linh kiện để kiểm tra tương thích.')
  }

  const uniqueIds = [...new Set(ids)]
  if (uniqueIds.length !== ids.length) {
    serviceError(400, 'Danh sách linh kiện không được chứa sản phẩm trùng lặp.')
  }

  const normalizedIds = ids.filter((id) => typeof id === 'string' && id.trim().length > 0)
  if (normalizedIds.length !== ids.length) {
    serviceError(400, 'Mỗi mã sản phẩm phải là chuỗi hợp lệ.')
  }

  const products = await prisma.product.findMany({
    where: { id: { in: normalizedIds }, isActive: true },
    include: {
      category: true,
      brand: true,
      specifications: true,
    },
  })

  const productMap = new Map(products.map((product) => [product.id, product]))
  const missingIds = normalizedIds.filter((id) => !productMap.has(id))
  if (missingIds.length > 0) {
    serviceError(404, 'Không tìm thấy một hoặc nhiều sản phẩm đã chọn.')
  }

  const selected = normalizedIds.map((productId) => {
    const product = productMap.get(productId)
    if (!product) serviceError(404, 'Không tìm thấy sản phẩm đã chọn.')
    return product
  })

  return evaluateCompatibility(selected)
}
