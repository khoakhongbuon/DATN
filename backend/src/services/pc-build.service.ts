import prisma from '../config/prisma'
import {
  cpuHasIntegratedGraphics,
  evaluateCompatibility,
  evaluateCpuMainboardPowerDelivery,
  type CompatibilityCandidate,
  type CompatibilityResult,
} from './pc-builder.service'

export type BuildRole =
  | 'CPU'
  | 'MAINBOARD'
  | 'RAM'
  | 'STORAGE'
  | 'GPU'
  | 'PSU'
  | 'CASE'
  | 'COOLER'
  | 'MONITOR'
  | 'KEYBOARD'
  | 'MOUSE'

export type BuildCandidate = CompatibilityCandidate & {
  role: BuildRole
  slug: string
  sku: string
  stock: number
  isActive: boolean
  image: string | null
  isFeatured?: boolean
}

export type OwnedBuildComponent = {
  role: BuildRole
  productName: string
}

export type BuildRequirements = {
  budgetVnd: number
  useCase: string
  prioritizedRoles?: BuildRole[]
  requestedRoles?: BuildRole[]
  excludedRoles?: BuildRole[]
  ownedComponents?: OwnedBuildComponent[]
  requiredCpuModel?: string
  requiredGpuModel?: string
}

export type BuildLine = {
  role: BuildRole
  id: string
  name: string
  slug: string
  sku: string
  price: number
  salePrice: number | null
  stock: number
  image: string | null
  listPrice: number
  appliedPrice: number
  savings: number
  owned: boolean
}

export type BuildAlternative = {
  items: BuildLine[]
  totalListPrice: number
  totalPayable: number
  totalSavings: number
  remainingBudget: number
  label?: string
  notes?: string
}

export type BuildRecommendation = {
  status: 'recommended' | 'over_budget' | 'insufficient_catalog' | 'needs_clarification' | 'no_compatible_build'
  budgetVnd: number
  items: BuildLine[]
  totalListPrice: number
  totalPayable: number
  totalSavings: number
  remainingBudget: number
  deficit: number
  withinBudget: boolean
  missingRoles: BuildRole[]
  verified: string[]
  unverified: string[]
  warnings: string[]
  alternatives: BuildAlternative[]
  clarificationQuestion?: string
  requiredCpuMatched?: boolean
  requiredCpuMessage?: string
  budgetExplanation?: string
}

export type BuildDependencies = {
  findCandidates: (
    roles: BuildRole[],
    ownedComponents: OwnedBuildComponent[],
  ) => Promise<BuildCandidate[]>
  evaluateCompatibility?: (products: CompatibilityCandidate[]) => CompatibilityResult
}

const MAX_DATABASE_CANDIDATES_PER_ROLE = 120
const MAX_CANDIDATES_PER_ROLE = 20
const MAX_BUILD_STATES = 96
const CORE_ROLES: BuildRole[] = ['CPU', 'MAINBOARD', 'RAM', 'STORAGE', 'PSU', 'CASE']
const DEFAULT_PERIPHERAL_ROLES: BuildRole[] = ['MONITOR']
const OPTIONAL_PERIPHERAL_ROLES: BuildRole[] = ['KEYBOARD', 'MOUSE']
const DIRECT_ROLE_NAMES = new Set<BuildRole>([
  'CPU', 'MAINBOARD', 'RAM', 'STORAGE', 'GPU', 'PSU', 'CASE', 'COOLER',
])

const categoryTerms: Record<BuildRole, string[]> = {
  CPU: ['cpu', 'processor', 'vi xu ly', 'bo xu ly'],
  MAINBOARD: ['mainboard', 'motherboard', 'bo mach chu'],
  RAM: ['ram', 'memory', 'bo nho'],
  STORAGE: ['ssd', 'hdd', 'storage', 'o cung'],
  GPU: ['gpu', 'vga', 'graphics', 'card man hinh', 'card do hoa'],
  PSU: ['psu', 'power supply', 'bo nguon', 'nguon'],
  CASE: ['case', 'vo may', 'thung may'],
  COOLER: ['cpu cooler', 'cooler', 'heatsink', 'tan nhiet'],
  MONITOR: ['monitor', 'display', 'man hinh'],
  KEYBOARD: ['keyboard', 'keyboards', 'ban phim'],
  MOUSE: ['mouse', 'chuot'],
}

type CatalogProduct = {
  id: string
  name: string
  slug: string
  sku: string
  price: number
  salePrice: number | null
  stock: number
  isActive: boolean
  isFeatured: boolean
  category: { id: string; name: string; slug: string } | null
  brand: { id: string; name: string; slug: string } | null
  specifications: CompatibilityCandidate['specifications']
  images: Array<{ url: string }>
}

function serviceError(status: number, message: string): never {
  throw { status, message }
}

function normalizeText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function matchesModel(candidate: { name: string; sku?: string }, requestedModel?: string): boolean {
  if (!requestedModel || !requestedModel.trim()) return false
  const normCandidate = normalizeText(candidate.name)
  const normSku = normalizeText(candidate.sku)
  const normRequested = normalizeText(requestedModel)

  if (normCandidate.includes(normRequested) || normSku.includes(normRequested)) return true

  const tokens = normRequested.split(/\s+/).filter((t) => t.length >= 2)
  if (tokens.length > 0 && tokens.every((token) => normCandidate.includes(token) || normSku.includes(token))) {
    return true
  }
  const keyIdentifier = requestedModel.match(/\b([0-9]{4,5}[a-zA-Z]*|[0-9]{3,4}\s*ti|[0-9]{3,4}\s*super)\b/i)
  if (keyIdentifier) {
    const keyNorm = normalizeText(keyIdentifier[0])
    if (normCandidate.includes(keyNorm) || normSku.includes(keyNorm)) return true
  }
  return false
}

function specificationValue(
  product: Pick<BuildCandidate, 'specifications'>,
  key: string,
): unknown {
  const specification = product.specifications?.find((candidate) => candidate && key in candidate)
  return specification
    ? Object.entries(specification).find(([field]) => field === key)?.[1]
    : undefined
}

function matchesCategoryTerm(text: string, term: string): boolean {
  const normTerm = normalizeText(term)
  if (!normTerm) return false
  const escaped = normTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`).test(text)
}

export function resolveBuildRole(product: Pick<BuildCandidate, 'name' | 'category' | 'specifications'>): BuildRole | undefined {
  const direct = normalizeText(specificationValue(product, 'productType')).replace(/\s/g, '')
  if (direct === 'cpu cooler' || direct === 'cpucooler') return 'COOLER'
  const directRole = direct.toUpperCase() as BuildRole
  if (DIRECT_ROLE_NAMES.has(directRole)) return directRole

  const searchOrder: BuildRole[] = [
    'COOLER', 'MAINBOARD', 'GPU', 'RAM', 'STORAGE', 'PSU',
    'CASE', 'MONITOR', 'KEYBOARD', 'MOUSE', 'CPU',
  ]

  const categoryText = normalizeText([
    product.category?.name ?? '',
    product.category?.slug ?? '',
  ].join(' '))
  if (categoryText) {
    const matchedByCategory = searchOrder.find((role) =>
      categoryTerms[role].some((term) => matchesCategoryTerm(categoryText, term)),
    )
    if (matchedByCategory) return matchedByCategory
  }

  const nameText = normalizeText(product.name)
  return searchOrder.find((role) =>
    categoryTerms[role].some((term) => matchesCategoryTerm(nameText, term)),
  )
}

function isValidPrice(product: BuildCandidate): boolean {
  if (!Number.isSafeInteger(product.price) || product.price < 0) return false
  if (product.salePrice === null) return true
  return Number.isSafeInteger(product.salePrice)
    && product.salePrice >= 0
    && product.salePrice <= product.price
}

function productPrice(product: BuildCandidate): number {
  return product.salePrice ?? product.price
}

function makeLine(product: BuildCandidate, owned: boolean): BuildLine {
  const appliedPrice = owned ? 0 : productPrice(product)
  const savings = owned || product.salePrice === null || product.salePrice >= product.price
    ? 0
    : product.price - product.salePrice

  return {
    role: product.role,
    id: product.id,
    name: product.name,
    slug: product.slug,
    sku: product.sku,
    price: product.price,
    salePrice: product.salePrice,
    stock: product.stock,
    image: product.image,
    listPrice: owned ? 0 : product.price,
    appliedPrice,
    savings,
    owned,
  }
}

function isRequiredGpu(requirements: BuildRequirements): boolean {
  const useCase = normalizeText(requirements.useCase)
  return requirements.requestedRoles?.includes('GPU') === true
    || requirements.prioritizedRoles?.includes('GPU') === true
    || /\b(gaming|graphics|do hoa|choi game)\b/.test(useCase)
}

function rolesForBuild(requirements: BuildRequirements): BuildRole[] {
  const excluded = new Set(requirements.excludedRoles ?? [])
  const owned = new Set((requirements.ownedComponents ?? []).map(({ role }) => role))
  const requested = new Set(requirements.requestedRoles ?? [])
  const roles = [
    ...CORE_ROLES.filter((role) => !owned.has(role)),
    ...DEFAULT_PERIPHERAL_ROLES.filter((role) => !excluded.has(role) && !owned.has(role)),
    ...OPTIONAL_PERIPHERAL_ROLES.filter(
      (role) => requested.has(role) && !excluded.has(role) && !owned.has(role),
    ),
  ]

  if (isRequiredGpu(requirements) && !excluded.has('GPU') && !owned.has('GPU')) {
    roles.push('GPU')
  }
  if (
    requested.has('COOLER')
    && !excluded.has('COOLER')
    && !owned.has('COOLER')
  ) {
    roles.push('COOLER')
  }

  return roles
}

function requiredOwnedRoles(requirements: BuildRequirements): OwnedBuildComponent[] {
  const roles = new Set<BuildRole>([...CORE_ROLES, ...DEFAULT_PERIPHERAL_ROLES])
  if (isRequiredGpu(requirements)) roles.add('GPU')
  if (requirements.requestedRoles?.includes('COOLER')) roles.add('COOLER')
  for (const role of OPTIONAL_PERIPHERAL_ROLES) {
    if (requirements.requestedRoles?.includes(role)) {
      roles.add(role)
    }
  }
  const excluded = new Set(requirements.excludedRoles ?? [])
  return (requirements.ownedComponents ?? []).filter(
    (item) => roles.has(item.role) && !excluded.has(item.role),
  )
}

function requiredRolesIncludingOwned(requirements: BuildRequirements): BuildRole[] {
  return [...new Set([
    ...rolesForBuild(requirements),
    ...requiredOwnedRoles(requirements).map(({ role }) => role),
  ])]
}

type MonitorSpecs = {
  resolutionTier?: '4K' | 'QHD' | 'FHD'
  refreshRateHz?: number
  panelType: string
  isIps: boolean
  isOled: boolean
  hasColorFocus: boolean
  screenInches?: number
  ports: string
  categoryUsage: string
  hasDigitalPort: boolean
  supportsHighBandwidth4k: boolean
}

function parseMonitorSpecs(monitor: BuildCandidate): MonitorSpecs {
  const extraRaw = specificationValue(monitor, 'extra')
  const extra = extraRaw && typeof extraRaw === 'object' && !Array.isArray(extraRaw)
    ? (extraRaw as Record<string, unknown>)
    : {}

  const resolutionRaw = typeof extra.resolution === 'string' ? extra.resolution : ''
  let resolutionTier: MonitorSpecs['resolutionTier']
  if (/\b(?:4k|uhd|3840)\b/i.test(resolutionRaw)) resolutionTier = '4K'
  else if (/\b(?:qhd|2k|2560|1440)\b/i.test(resolutionRaw)) resolutionTier = 'QHD'
  else if (/\b(?:fhd|1920|1080)\b/i.test(resolutionRaw)) resolutionTier = 'FHD'

  const refreshRaw = typeof extra.refreshRate === 'string'
    ? extra.refreshRate
    : typeof extra.refreshRate === 'number'
      ? String(extra.refreshRate)
      : ''
  const hzMatch = refreshRaw.match(/(\d{2,3})/)
  const refreshRateHz = hzMatch ? Number(hzMatch[1]) : undefined

  const panelType = typeof extra.panelType === 'string' ? extra.panelType : ''
  const categoryUsage = typeof extra.categoryUsage === 'string' ? extra.categoryUsage : ''
  const ports = typeof extra.ports === 'string' ? extra.ports : ''
  const sizeRaw = typeof extra.screenSize === 'string' ? extra.screenSize : ''
  const sizeMatch = sizeRaw.match(/(\d{2}(?:\.\d+)?)/)
  const screenInches = sizeMatch ? Number(sizeMatch[1]) : undefined

  const isOled = /oled/i.test(panelType)
  const isIps = /ips/i.test(panelType) || isOled
  const hasColorFocus = /quantum\s*dot|oled|creator|work|productivity|type-c|kvm/i.test(
    `${panelType} ${categoryUsage} ${ports}`,
  )
  const hasDigitalPort = ports === '' || /hdmi|displayport|dp\b|type-c|usb-c/i.test(ports)
  const supportsHighBandwidth4k = ports === '' || /hdmi\s*2\.1|displayport\s*1\.[45]|dp\s*1\.[45]|type-c/i.test(ports)

  return {
    resolutionTier,
    refreshRateHz,
    panelType,
    isIps,
    isOled,
    hasColorFocus,
    screenInches,
    ports,
    categoryUsage,
    hasDigitalPort,
    supportsHighBandwidth4k,
  }
}

function getGpuTierInfo(gpu: BuildCandidate | undefined): { hasDiscrete: boolean; vramGb: number; isHighEnd: boolean; isMidPlus: boolean } {
  if (!gpu) return { hasDiscrete: false, vramGb: 0, isHighEnd: false, isMidPlus: false }
  const vramVal = specificationValue(gpu, 'vram')
  const vramGb = typeof vramVal === 'number' && Number.isFinite(vramVal) ? vramVal : 0
  const name = gpu.name
  const isHighEnd = vramGb >= 12 || /\b(?:4070|4080|4090|5070|5080|5090|7800\s*xt|7900)\b/i.test(name)
  const isMidPlus = isHighEnd || vramGb >= 8 || /\b(?:4060\s*ti|5060\s*ti)\b/i.test(name)
  return { hasDiscrete: true, vramGb, isHighEnd, isMidPlus }
}

function isMonitorCompatibleWithGpu(
  monitor: BuildCandidate,
  gpu: BuildCandidate | undefined,
  requirements: BuildRequirements,
): { compatible: boolean; reason?: string } {
  const specs = parseMonitorSpecs(monitor)
  if (!specs.hasDigitalPort && gpu) {
    return { compatible: false, reason: `Màn hình ${monitor.name} thiếu cổng kết nối số (HDMI/DisplayPort) cho card đồ họa rời.` }
  }
  const gpuInfo = getGpuTierInfo(gpu)
  if (specs.resolutionTier === '4K' && (specs.refreshRateHz ?? 0) >= 120) {
    if (!specs.supportsHighBandwidth4k) {
      return { compatible: false, reason: `Màn hình ${monitor.name} không có cổng HDMI 2.1 hoặc DisplayPort 1.4 để xuất 4K tần số quét cao.` }
    }
    if (!gpuInfo.hasDiscrete || (!gpuInfo.isHighEnd && requirements.useCase.toLowerCase().includes('gaming'))) {
      return { compatible: false, reason: `GPU hiện tại chưa phù hợp để kéo màn hình 4K ${specs.refreshRateHz}Hz (${monitor.name}).` }
    }
  }
  return { compatible: true }
}

function scoreMonitorCandidate(
  monitor: BuildCandidate,
  gpu: BuildCandidate | undefined,
  requirements: BuildRequirements,
): number {
  const specs = parseMonitorSpecs(monitor)
  const gpuInfo = getGpuTierInfo(gpu)
  const useCase = normalizeText(requirements.useCase)
  const isOffice = useCase.includes('office')
  const isGraphics = useCase.includes('graphics') || useCase.includes('do hoa')
  const isGaming = /\b(gaming|choi game)\b/.test(useCase)
  const budget = requirements.budgetVnd

  let score = 2

  if (isOffice) {
    if (specs.isIps) score += 14
    if (/office|study|productivity|eye\s*care/i.test(`${specs.categoryUsage} ${monitor.name}`)) score += 12
    if (specs.screenInches && specs.screenInches >= 24 && specs.screenInches <= 27) score += 6
    if (specs.resolutionTier === '4K' || (specs.refreshRateHz ?? 0) >= 180 || productPrice(monitor) > 7000000) {
      score -= 30
    }
    return score
  }

  if (isGraphics) {
    if (specs.isIps) score += 18
    if (specs.hasColorFocus) score += 26
    if (specs.screenInches && specs.screenInches >= 27) score += 8
    if (budget >= 40000000) {
      if (specs.resolutionTier === '4K' && (gpuInfo.isHighEnd || gpuInfo.vramGb >= 12)) score += 45
      else if (specs.resolutionTier === 'QHD') score += 38
      else if (specs.resolutionTier === 'FHD') score -= 25
    } else if (budget >= 25000000) {
      if (specs.resolutionTier === 'QHD') score += 36
      else if (specs.resolutionTier === 'FHD') score -= 18
      else if (specs.resolutionTier === '4K') score -= 10
    } else {
      if (specs.resolutionTier === 'FHD' && specs.isIps) score += 18
    }
    return score
  }

  // Gaming or general performance build
  if (isGaming || !isOffice) {
    if (specs.isOled) score += 14
    else if (specs.isIps) score += 10
    else if (/va/i.test(specs.panelType)) score += 3

    if (/gaming|esports/i.test(specs.categoryUsage)) score += 6

    if (budget >= 35000000) {
      if (specs.resolutionTier === 'QHD') score += 45
      else if (specs.resolutionTier === '4K') score += gpuInfo.isHighEnd && budget >= 48000000 ? 48 : -15
      else if (specs.resolutionTier === 'FHD') score -= gpuInfo.isMidPlus ? 30 : 10

      if ((specs.refreshRateHz ?? 0) >= 144 && (specs.refreshRateHz ?? 0) <= 200) score += 26
      else if ((specs.refreshRateHz ?? 0) > 200) score += 20
      else if ((specs.refreshRateHz ?? 0) <= 100) score -= 18
    } else if (budget >= 24000000) {
      if (specs.resolutionTier === 'QHD') score += 38
      else if (specs.resolutionTier === 'FHD' && (specs.refreshRateHz ?? 0) >= 144) score += 26
      else if (specs.resolutionTier === '4K') score -= 25

      if ((specs.refreshRateHz ?? 0) >= 144) score += 18
      else if ((specs.refreshRateHz ?? 0) <= 100) score -= 12
    } else {
      if (specs.resolutionTier === 'FHD' && (specs.refreshRateHz ?? 0) >= 144) score += 24
      else if (specs.resolutionTier === 'FHD') score += 12
      else if (specs.resolutionTier === '4K' || (specs.refreshRateHz ?? 0) >= 240) score -= 25
    }
    return score
  }

  return score
}

function candidateUtility(product: BuildCandidate, requirements: BuildRequirements): number {
  const numberSpec = (key: string) => {
    const value = specificationValue(product, key)
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value)
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    }
    return 0
  }

  let capability = 1
  switch (product.role) {
    case 'CPU':
      capability += numberSpec('cores') * 4 + numberSpec('threads') * 2 + numberSpec('boostClock') * 3
      break
    case 'GPU':
      capability += numberSpec('vram') * 10 + numberSpec('powerConsumption') / 4
      break
    case 'RAM':
      capability += numberSpec('capacity') * 3 + numberSpec('speed') / 1000
      break
    case 'STORAGE':
      capability += numberSpec('capacityGB') / 200
      if (normalizeText(specificationValue(product, 'storageInterface')).includes('nvme')) {
        capability += 6
      }
      break
    case 'MAINBOARD':
      if (specificationValue(product, 'pcieVersion')?.toString().includes('5.0')) capability += 6
      else if (specificationValue(product, 'pcieVersion')?.toString().includes('4.0')) capability += 3
      break
    case 'PSU':
      capability += numberSpec('wattage') / 80
      break
    case 'COOLER':
      capability += numberSpec('height') / 20
      break
    case 'MONITOR': {
      return scoreMonitorCandidate(product, undefined, requirements)
    }
    default:
      break
  }

  const useCase = normalizeText(requirements.useCase)
  let roleWeight = requirements.prioritizedRoles?.includes(product.role) ? 2 : 1
  if (product.role === 'GPU' && /\b(gaming|graphics|do hoa|choi game)\b/.test(useCase)) {
    roleWeight *= 2.5
  }
  if (product.role === 'CPU' && (useCase.includes('programming') || useCase.includes('gaming'))) {
    roleWeight *= 1.5
  }

  let modelMatchBonus = 0
  if (product.role === 'CPU' && requirements.requiredCpuModel && matchesModel(product, requirements.requiredCpuModel)) {
    modelMatchBonus = 50000
  }
  if (product.role === 'GPU' && requirements.requiredGpuModel && matchesModel(product, requirements.requiredGpuModel)) {
    modelMatchBonus = 50000
  }

  // Office builds do not benefit from oversized PSUs (> 650W)
  if (product.role === 'PSU' && useCase.includes('office')) {
    const watts = numberSpec('wattage')
    capability = 1 + Math.min(watts, 650) / 80
  }

  return (capability * roleWeight) + modelMatchBonus
}

function scoreBuildState(
  products: BuildCandidate[],
  payable: number,
  budgetVnd: number,
  requirements: BuildRequirements,
): number {
  const gpu = products.find((p) => p.role === 'GPU')
  const baseScore = products.reduce((sum, product) => {
    if (product.role === 'MONITOR') {
      return sum + scoreMonitorCandidate(product, gpu, requirements)
    }
    return sum + candidateUtility(product, requirements)
  }, 0)
  if (budgetVnd <= 0 || payable <= 0) return baseScore

  const useCase = normalizeText(requirements.useCase)
  const isOffice = useCase.includes('office')
  const isGaming = /\b(gaming|choi game)\b/.test(useCase)
  const cpu = products.find((p) => p.role === 'CPU')
  const psu = products.find((p) => p.role === 'PSU')

  let balancePenalty = 0
  if (cpu && payable > 0) {
    const cpuShare = productPrice(cpu) / Math.max(budgetVnd, payable)
    if (isGaming && cpuShare > 0.36) {
      balancePenalty += (cpuShare - 0.36) * 200
    } else if (isOffice && budgetVnd <= 25000000 && cpuShare > 0.45) {
      balancePenalty += (cpuShare - 0.45) * 200
    }
  }
  if (psu && isOffice) {
    const psuShare = productPrice(psu) / Math.max(budgetVnd, payable)
    if (psuShare > 0.14) {
      balancePenalty += (psuShare - 0.14) * 150
    }
  }

  const utilizationRatio = payable <= budgetVnd ? payable / budgetVnd : 0
  const utilizationBonus = utilizationRatio * 20

  return baseScore + utilizationBonus - balancePenalty
}

function validPurchaseCandidate(product: BuildCandidate): boolean {
  return product.isActive && product.stock > 0 && isValidPrice(product)
}

function shortlistCandidates(
  candidates: BuildCandidate[],
  requirements: BuildRequirements,
  currentStates: BuildState[] = [],
): BuildCandidate[] {
  const valid = candidates.filter(validPurchaseCandidate)
  if (valid.length <= MAX_CANDIDATES_PER_ROLE) return valid

  const selected = new Map<string, BuildCandidate>()

  // 1. Required model match first
  for (const candidate of valid) {
    if (candidate.role === 'CPU' && requirements.requiredCpuModel && matchesModel(candidate, requirements.requiredCpuModel)) {
      selected.set(candidate.id, candidate)
    }
    if (candidate.role === 'GPU' && requirements.requiredGpuModel && matchesModel(candidate, requirements.requiredGpuModel)) {
      selected.set(candidate.id, candidate)
    }
  }

  // 2. Mainboard socket awareness
  if (valid[0]?.role === 'MAINBOARD' && currentStates.length > 0) {
    const activeSockets = new Set<string>()
    for (const state of currentStates) {
      const cpu = state.products.find((p) => p.role === 'CPU')
      if (cpu) {
        const socket = specificationValue(cpu, 'socket')
        if (typeof socket === 'string' && socket.trim()) activeSockets.add(socket.trim().toUpperCase())
      }
    }
    for (const socket of activeSockets) {
      const socketMbs = valid.filter((mb) => {
        const mbSocket = specificationValue(mb, 'socket')
        return typeof mbSocket === 'string' && mbSocket.trim().toUpperCase() === socket
      })
      const sortedByCap = [...socketMbs].sort((a, b) => candidateUtility(b, requirements) - candidateUtility(a, requirements))
      const sortedByPrice = [...socketMbs].sort((a, b) => productPrice(a) - productPrice(b))
      for (const mb of [...sortedByCap.slice(0, 3), ...sortedByPrice.slice(0, 3)]) {
        selected.set(mb.id, mb)
      }
    }
  }

  // 3. RAM type awareness
  if (valid[0]?.role === 'RAM' && currentStates.length > 0) {
    const activeRamTypes = new Set<string>()
    for (const state of currentStates) {
      const mb = state.products.find((p) => p.role === 'MAINBOARD')
      if (mb) {
        const ramType = specificationValue(mb, 'ramType')
        if (typeof ramType === 'string' && ramType.trim()) activeRamTypes.add(ramType.trim().toUpperCase())
      }
    }
    for (const ramType of activeRamTypes) {
      const typeRams = valid.filter((ram) => {
        const type = specificationValue(ram, 'type')
        return typeof type === 'string' && type.trim().toUpperCase().includes(ramType)
      })
      const sortedByCap = [...typeRams].sort((a, b) => candidateUtility(b, requirements) - candidateUtility(a, requirements))
      const sortedByPrice = [...typeRams].sort((a, b) => productPrice(a) - productPrice(b))
      for (const r of [...sortedByCap.slice(0, 3), ...sortedByPrice.slice(0, 3)]) {
        selected.set(r.id, r)
      }
    }
  }

  // 4. Budget-quantile and capability-diverse selection so lower-budget parts are never starved
  const sortedByPrice = [...valid].sort((left, right) => productPrice(left) - productPrice(right))
  const affordable = sortedByPrice.filter((c) => productPrice(c) <= requirements.budgetVnd)
  const pool = affordable.length > 0 ? affordable : sortedByPrice

  // Sample across price quantiles (cheapest -> mid -> high affordable)
  const quantileSteps = 8
  for (let i = 0; i < quantileSteps; i++) {
    if (pool.length === 0 || selected.size >= MAX_CANDIDATES_PER_ROLE) break
    const idx = Math.min(pool.length - 1, Math.floor((i * (pool.length - 1)) / Math.max(1, quantileSteps - 1)))
    selected.set(pool[idx].id, pool[idx])
  }

  const byCap = [...pool].sort(
    (left, right) => candidateUtility(right, requirements) - candidateUtility(left, requirements),
  )
  for (const product of byCap) {
    if (selected.size >= MAX_CANDIDATES_PER_ROLE - 4) break
    selected.set(product.id, product)
  }
  for (const product of sortedByPrice) {
    if (selected.size >= MAX_CANDIDATES_PER_ROLE) break
    selected.set(product.id, product)
  }

  return [...selected.values()]
}

function isCoreCompatibilityRole(role: BuildRole): boolean {
  return CORE_ROLES.includes(role) || role === 'GPU' || role === 'COOLER'
}

type BuildState = {
  products: BuildCandidate[]
  score: number
  payable: number
  hasRequiredCpu: boolean
}

function pruneStates(
  states: BuildState[],
  budgetVnd?: number,
  hasRequiredCpuReq: boolean = false,
  minRemainingCost: number = 0,
): BuildState[] {
  const budget = budgetVnd ?? Infinity
  const withinBudget = states.filter((s) => s.payable + minRemainingCost <= budget)
  const overBudget = states.filter((s) => s.payable + minRemainingCost > budget)

  const scoreSort = (a: BuildState, b: BuildState) => {
    if (hasRequiredCpuReq && a.hasRequiredCpu !== b.hasRequiredCpu) {
      return a.hasRequiredCpu ? -1 : 1
    }
    return b.score - a.score || b.payable - a.payable
  }

  const overBudgetSort = (a: BuildState, b: BuildState) => {
    if (hasRequiredCpuReq && a.hasRequiredCpu !== b.hasRequiredCpu) {
      return a.hasRequiredCpu ? -1 : 1
    }
    return a.payable - b.payable || b.score - a.score
  }

  const retained = new Map<string, BuildState>()

  const sortedWithin = [...withinBudget].sort(scoreSort)
  for (const s of sortedWithin) {
    const key = s.products.map((p) => p.id).sort().join('|')
    retained.set(key, s)
    if (retained.size >= 64) break
  }

  const sortedOver = [...overBudget].sort(overBudgetSort)
  for (const s of sortedOver) {
    const key = s.products.map((p) => p.id).sort().join('|')
    retained.set(key, s)
    if (retained.size >= MAX_BUILD_STATES) break
  }

  if (retained.size === 0) {
    for (const s of [...states].sort(scoreSort)) {
      const key = s.products.map((p) => p.id).sort().join('|')
      retained.set(key, s)
      if (retained.size >= MAX_BUILD_STATES) break
    }
  }

  return [...retained.values()]
}

function statePayable(products: BuildCandidate[], ownedIds: Set<string>): number {
  return products.reduce(
    (total, product) => total + (ownedIds.has(product.id) ? 0 : productPrice(product)),
    0,
  )
}

function evaluateState(
  products: BuildCandidate[],
  evaluate: (products: CompatibilityCandidate[]) => CompatibilityResult,
): CompatibilityResult {
  return evaluate(products.filter((product) => isCoreCompatibilityRole(product.role)))
}

function createResult(
  status: BuildRecommendation['status'],
  budgetVnd: number,
  products: BuildCandidate[] = [],
  ownedIds: Set<string> = new Set(),
  missingRoles: BuildRole[] = [],
  warnings: string[] = [],
  unverified: string[] = [],
  clarificationQuestion?: string,
): BuildRecommendation {
  const items = products.map((product) => makeLine(product, ownedIds.has(product.id)))
  const totals = summarizeBuild(items, budgetVnd)
  const isCompleteBuild = status === 'recommended' || status === 'over_budget'
  const { totalListPrice, totalPayable, totalSavings } = totals
  const remainingBudget = isCompleteBuild ? totals.remainingBudget : 0
  const deficit = isCompleteBuild ? Math.max(0, totalPayable - budgetVnd) : 0

  return {
    status,
    budgetVnd,
    items,
    totalListPrice,
    totalPayable,
    totalSavings,
    remainingBudget,
    deficit,
    withinBudget: status === 'recommended' && deficit === 0,
    missingRoles,
    verified: [],
    unverified,
    warnings,
    alternatives: [],
    ...(clarificationQuestion ? { clarificationQuestion } : {}),
  }
}

function summarizeBuild(items: BuildLine[], budgetVnd: number) {
  const totalListPrice = items.reduce((total, item) => total + item.listPrice, 0)
  const totalPayable = items.reduce((total, item) => total + item.appliedPrice, 0)
  const totalSavings = items.reduce((total, item) => total + item.savings, 0)
  return {
    totalListPrice,
    totalPayable,
    totalSavings,
    remainingBudget: Math.max(0, budgetVnd - totalPayable),
  }
}

function getCompatibilityNotes(
  products: BuildCandidate[],
  result: CompatibilityResult,
): { verified: string[]; unverified: string[]; warnings: string[] } {
  const verified: string[] = []
  const unverified = [...result.warnings]
  const find = (role: BuildRole) => products.find((product) => product.role === role)
  const cpu = find('CPU')
  const motherboard = find('MAINBOARD')
  const ram = find('RAM')
  const gpu = find('GPU')
  const caseProduct = find('CASE')
  const cooler = find('COOLER')
  const psu = find('PSU')
  const has = (product: BuildCandidate | undefined, field: string) =>
    product && specificationValue(product, field) !== null
      && specificationValue(product, field) !== undefined

  if (cpu && motherboard) {
    if (has(cpu, 'socket') && has(motherboard, 'socket')) verified.push('Socket CPU/mainboard đã được kiểm tra.')
    else unverified.push('Chưa thể xác minh socket CPU/mainboard do thiếu thông số socket.')
  }
  if (motherboard && ram) {
    if (has(motherboard, 'ramType') && has(ram, 'type')) verified.push('Loại RAM tương thích với mainboard đã được kiểm tra.')
    else unverified.push('Chưa thể xác minh loại RAM có phù hợp mainboard do thiếu thông số bộ nhớ.')
  }
  if (gpu && caseProduct) {
    if (has(gpu, 'length') && has(caseProduct, 'gpuClearance')) verified.push('Khoảng trống lắp GPU trong case đã được kiểm tra.')
    else unverified.push('Chưa thể xác minh GPU có vừa case do thiếu thông số kích thước.')
  }
  if (cooler && caseProduct) {
    if (has(cooler, 'height') && has(caseProduct, 'cpuCoolerClearance')) verified.push('Khoảng trống lắp tản nhiệt trong case đã được kiểm tra.')
    else unverified.push('Chưa thể xác minh tản nhiệt có vừa case do thiếu thông số chiều cao.')
  }
  if (psu && (cpu || gpu)) {
    if (has(psu, 'wattage') && (!cpu || has(cpu, 'tdp')) && (!gpu || has(gpu, 'powerConsumption'))) {
      verified.push('Dữ liệu công suất linh kiện đã được dùng để ước tính PSU.')
    } else {
      unverified.push('Chưa thể ước tính đầy đủ công suất PSU do thiếu thông số công suất linh kiện.')
    }
  }

  return {
    verified,
    unverified: [...new Set(unverified)],
    warnings: [...result.warnings, ...result.errors],
  }
}

function buildRoleFromCatalogProduct(product: CatalogProduct): BuildCandidate | undefined {
  const role = resolveBuildRole(product)
  if (!role) return undefined
  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    sku: product.sku,
    price: product.price,
    salePrice: product.salePrice,
    stock: product.stock,
    isActive: product.isActive,
    image: product.images[0]?.url ?? null,
    role,
    category: product.category,
    brand: product.brand,
    specifications: product.specifications,
    isFeatured: product.isFeatured,
  }
}

async function findCatalogCandidates(
  roles: BuildRole[],
  ownedComponents: OwnedBuildComponent[],
): Promise<BuildCandidate[]> {
  const categories = await prisma.category.findMany({
    select: { id: true, name: true, slug: true },
  })
  const categoryIdsByRole = new Map<BuildRole, string[]>()

  for (const category of categories) {
    const role = resolveBuildRole({
      name: '',
      category,
      specifications: [],
    })
    if (!role || !roles.includes(role)) continue
    const ids = categoryIdsByRole.get(role) ?? []
    ids.push(category.id)
    categoryIdsByRole.set(role, ids)
  }

  const candidatesByRole = await Promise.all(roles.map(async (role) => {
    const categoryIds = categoryIdsByRole.get(role) ?? []
    const directType = role === 'COOLER' ? ['COOLER', 'CPU_COOLER'] : [role]
    const products = await prisma.product.findMany({
      where: {
        OR: [
          { categoryId: { in: categoryIds } },
          { specifications: { some: { productType: { in: directType } } } },
        ],
        isActive: true,
        stock: { gt: 0 },
      },
      orderBy: [{ isFeatured: 'desc' }, { price: 'asc' }],
      take: MAX_DATABASE_CANDIDATES_PER_ROLE,
      include: {
        category: { select: { id: true, name: true, slug: true } },
        brand: { select: { id: true, name: true, slug: true } },
        specifications: true,
        images: {
          select: { url: true },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          take: 1,
        },
      },
    })
    return products
      .map((product) => buildRoleFromCatalogProduct(product))
      .filter((product): product is BuildCandidate => product?.role === role)
  }))

  const ownedNames = [...new Set(ownedComponents.map(({ productName }) => productName.trim()).filter(Boolean))]
  const ownedProducts = ownedNames.length === 0
    ? []
    : await prisma.product.findMany({
      where: {
        OR: ownedNames.map((name) => ({ name: { equals: name, mode: 'insensitive' as const } })),
      },
      orderBy: [{ updatedAt: 'desc' }],
      take: ownedNames.length * 3,
      include: {
        category: { select: { id: true, name: true, slug: true } },
        brand: { select: { id: true, name: true, slug: true } },
        specifications: true,
        images: {
          select: { url: true },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          take: 1,
        },
      },
    })

  const exactOwnedProducts = ownedProducts
    .map((product) => buildRoleFromCatalogProduct(product))
    .filter((product): product is BuildCandidate =>
      product !== undefined
      && ownedComponents.some((owned) =>
        owned.role === product.role
        && normalizeText(owned.productName) === normalizeText(product.name),
      ),
    )

  return [...candidatesByRole.flat(), ...exactOwnedProducts]
}

const defaultDependencies: BuildDependencies = {
  findCandidates: findCatalogCandidates,
  evaluateCompatibility,
}

export async function recommendBuild(
  requirements: BuildRequirements,
  dependencies: BuildDependencies = defaultDependencies,
): Promise<BuildRecommendation> {
  if (!Number.isSafeInteger(requirements.budgetVnd) || requirements.budgetVnd <= 0) {
    serviceError(400, 'Ngân sách cấu hình phải là số nguyên dương hợp lệ.')
  }

  const roles = rolesForBuild(requirements)
  const ownedComponents = requiredOwnedRoles(requirements)
  let fetchedCandidates: BuildCandidate[]
  try {
    const rolesToFetch = [...new Set([...requiredRolesIncludingOwned(requirements), 'COOLER' as BuildRole])]
    fetchedCandidates = await dependencies.findCandidates(
      rolesToFetch,
      ownedComponents,
    )
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error) throw error
    serviceError(500, 'Lỗi truy vấn dữ liệu sản phẩm để tư vấn cấu hình.')
  }

  const uniqueCandidates = [...new Map(fetchedCandidates.map((candidate) => [candidate.id, candidate])).values()]
  const ownedByRole = new Map<BuildRole, BuildCandidate>()
  const ownedIds = new Set<string>()
  const unmatchedOwned: BuildRole[] = []

  for (const owned of ownedComponents) {
    const matches = uniqueCandidates.filter((candidate) =>
      candidate.role === owned.role
      && normalizeText(candidate.name) === normalizeText(owned.productName),
    )
    if (matches.length !== 1) {
      unmatchedOwned.push(owned.role)
      continue
    }
    ownedByRole.set(owned.role, matches[0])
    ownedIds.add(matches[0].id)
  }

  if (unmatchedOwned.length > 0) {
    const distinctRoles = [...new Set(unmatchedOwned)]
    return createResult(
      'needs_clarification',
      requirements.budgetVnd,
      [],
      new Set(),
      [],
      ['Không thể xác định chính xác linh kiện khách đã có từ dữ liệu catalog.'],
      distinctRoles.map((role) => `${role} đang có chưa xác minh được; cần tên model chính xác.`),
      `Bạn cho biết tên model chính xác của ${distinctRoles.join(', ')} đang có được không?`,
    )
  }

  // If GPU was inferred from useCase (not explicitly requested) and even the cheapest GPU
  // cannot fit in budget alongside minimum required components, fall back to an iGPU build.
  const gpuFallbackNotes: string[] = []
  let activeRoles = [...roles]
  if (
    activeRoles.includes('GPU')
    && requirements.budgetVnd < 20000000
    && !requirements.requestedRoles?.includes('GPU')
    && !requirements.requiredGpuModel
    && !requirements.requiredCpuModel
  ) {
    const validGpus = uniqueCandidates.filter((c) => c.role === 'GPU' && validPurchaseCandidate(c))
    const validIgpuCpus = uniqueCandidates.filter(
      (c) => c.role === 'CPU' && validPurchaseCandidate(c) && cpuHasIntegratedGraphics(c) !== false,
    )
    if (validGpus.length > 0 && validIgpuCpus.length > 0) {
      const cheapestGpu = Math.min(...validGpus.map(productPrice))
      const minOtherRoles = activeRoles
        .filter((r) => r !== 'GPU' && !ownedByRole.has(r))
        .reduce((sum, r) => {
          const validForRole = uniqueCandidates.filter((c) => c.role === r && validPurchaseCandidate(c))
          return sum + (validForRole.length > 0 ? Math.min(...validForRole.map(productPrice)) : 0)
        }, 0)
      if (minOtherRoles + cheapestGpu > requirements.budgetVnd) {
        activeRoles = activeRoles.filter((r) => r !== 'GPU')
        gpuFallbackNotes.push(
          `Ngân sách ${requirements.budgetVnd.toLocaleString()} đ chưa đủ cho card đồ họa rời (từ ${cheapestGpu.toLocaleString()} đ); hệ thống đề xuất cấu hình dùng đồ họa tích hợp (iGPU) cân đối trong ngân sách.`,
        )
      }
    }
  }

  // Automatically include CPU Cooler for higher-budget or high-TDP builds when coolers exist in catalog
  const hasCoolersInCatalog = uniqueCandidates.some((c) => c.role === 'COOLER' && validPurchaseCandidate(c))
  if (
    hasCoolersInCatalog
    && !activeRoles.includes('COOLER')
    && !requirements.excludedRoles?.includes('COOLER')
    && !ownedByRole.has('COOLER')
    && (requirements.budgetVnd >= 25000000 || (requirements.requiredCpuModel && /\b(?:k|kf|ks|x|x3d|ryzen\s+9)\b/i.test(requirements.requiredCpuModel)))
  ) {
    activeRoles.push('COOLER')
  }

  const missingRoles = activeRoles.filter((role) => {
    if (ownedByRole.has(role)) return false
    const candidates = uniqueCandidates.filter((candidate) =>
      candidate.role === role && validPurchaseCandidate(candidate),
    )
    return candidates.length === 0
  })
  if (missingRoles.length > 0) {
    return createResult(
      'insufficient_catalog',
      requirements.budgetVnd,
      [],
      ownedIds,
      missingRoles,
      [`Catalog hiện không có đủ sản phẩm còn bán cho: ${missingRoles.join(', ')}.`],
      [],
    )
  }

  const hasCpuRequirement = Boolean(requirements.requiredCpuModel)
  let requiredCpuFoundInCatalog = false
  if (requirements.requiredCpuModel) {
    requiredCpuFoundInCatalog = uniqueCandidates.some((c) =>
      c.role === 'CPU' && validPurchaseCandidate(c) && matchesModel(c, requirements.requiredCpuModel),
    )
    if (!requiredCpuFoundInCatalog) {
      return createResult(
        'insufficient_catalog',
        requirements.budgetVnd,
        [],
        ownedIds,
        ['CPU'],
        [`Không tìm thấy sản phẩm CPU phù hợp với yêu cầu "${requirements.requiredCpuModel}" còn hàng trong catalog.`],
        [],
      )
    }
  }

  const selectedOwned = [...ownedByRole.values()]
  const searchRoles = activeRoles
    .filter((role) => !ownedByRole.has(role))
    .sort((left, right) => {
      const order: BuildRole[] = [
        'CPU', 'MAINBOARD', 'RAM', 'GPU', 'CASE', 'PSU', 'STORAGE',
        'COOLER', 'MONITOR', 'KEYBOARD', 'MOUSE',
      ]
      return order.indexOf(left) - order.indexOf(right)
    })
  const willHaveGpu = activeRoles.includes('GPU') || ownedByRole.has('GPU')
  const minCostByRole = new Map<BuildRole, number>()
  for (const role of searchRoles) {
    const validForRole = uniqueCandidates.filter((c) => c.role === role && validPurchaseCandidate(c))
    minCostByRole.set(role, validForRole.length > 0 ? Math.min(...validForRole.map(productPrice)) : 0)
  }

  // Reserve a realistic monitor floor for mid/high-end Gaming & Graphics builds when budget allows,
  // so earlier PC components do not starve the monitor down to an entry 1.89M office display.
  if (searchRoles.includes('MONITOR') && !ownedByRole.has('MONITOR')) {
    const validMonitors = uniqueCandidates.filter((c) => c.role === 'MONITOR' && validPurchaseCandidate(c))
    const useCaseNorm = normalizeText(requirements.useCase)
    const isGraphics = useCaseNorm.includes('graphics') || useCaseNorm.includes('do hoa')
    const isGaming = /\b(gaming|choi game)\b/.test(useCaseNorm)
    const minNonMonitorCost = searchRoles
      .filter((r) => r !== 'MONITOR')
      .reduce((sum, r) => sum + (minCostByRole.get(r) ?? 0), 0)

    let preferredMonitorPool: BuildCandidate[] = []
    if (isGaming && requirements.budgetVnd >= 35000000) {
      preferredMonitorPool = validMonitors.filter((m) => {
        const s = parseMonitorSpecs(m)
        return (s.resolutionTier === 'QHD' || s.resolutionTier === '4K') && (s.refreshRateHz ?? 0) >= 144
      })
    } else if (isGaming && requirements.budgetVnd >= 24000000) {
      preferredMonitorPool = validMonitors.filter((m) => {
        const s = parseMonitorSpecs(m)
        return (s.resolutionTier === 'QHD' || (s.resolutionTier === 'FHD' && (s.screenInches ?? 24) >= 27))
          && (s.refreshRateHz ?? 0) >= 144
      })
    } else if (isGaming && requirements.budgetVnd >= 20000000) {
      preferredMonitorPool = validMonitors.filter((m) => (parseMonitorSpecs(m).refreshRateHz ?? 0) >= 144)
    } else if (isGraphics && requirements.budgetVnd >= 35000000) {
      preferredMonitorPool = validMonitors.filter((m) => {
        const s = parseMonitorSpecs(m)
        return s.isIps && (s.resolutionTier === 'QHD' || s.resolutionTier === '4K') && s.hasColorFocus
      })
      if (preferredMonitorPool.length === 0) {
        preferredMonitorPool = validMonitors.filter((m) => {
          const s = parseMonitorSpecs(m)
          return s.isIps && (s.resolutionTier === 'QHD' || s.resolutionTier === '4K')
        })
      }
    } else if (isGraphics && requirements.budgetVnd >= 25000000) {
      preferredMonitorPool = validMonitors.filter((m) => {
        const s = parseMonitorSpecs(m)
        return s.isIps && s.resolutionTier === 'QHD'
      })
    }

    if (preferredMonitorPool.length > 0) {
      const preferredFloor = Math.min(...preferredMonitorPool.map(productPrice))
      if (minNonMonitorCost + preferredFloor <= requirements.budgetVnd) {
        minCostByRole.set('MONITOR', preferredFloor)
      }
    }
  }

  const evaluate = dependencies.evaluateCompatibility ?? evaluateCompatibility
  let states: BuildState[] = [{
    products: selectedOwned,
    score: scoreBuildState(selectedOwned, 0, requirements.budgetVnd, requirements),
    payable: 0,
    hasRequiredCpu: selectedOwned.some((p) => p.role === 'CPU' && requirements.requiredCpuModel && matchesModel(p, requirements.requiredCpuModel)),
  }]
  let lastCompatibilityErrors: string[] = []

  for (let roleIndex = 0; roleIndex < searchRoles.length; roleIndex++) {
    const role = searchRoles[roleIndex]
    let poolForRole = uniqueCandidates.filter((candidate) => candidate.role === role)
    if (role === 'CPU' && requirements.requiredCpuModel && requiredCpuFoundInCatalog) {
      poolForRole = poolForRole.filter((c) => matchesModel(c, requirements.requiredCpuModel))
    } else if (role === 'CPU' && !willHaveGpu) {
      const igpuPool = poolForRole.filter((c) => cpuHasIntegratedGraphics(c) !== false)
      if (igpuPool.length > 0) poolForRole = igpuPool
    }
    const roleCandidates = shortlistCandidates(
      poolForRole,
      requirements,
      states,
    )
    const nextStates: BuildState[] = []

    for (const state of states) {
      for (const candidate of roleCandidates) {
        if (state.products.some((product) => product.id === candidate.id || product.role === role)) continue
        const products = [...state.products, candidate]
        const compatibility = evaluateState(products, evaluate)
        if (!compatibility.compatible) {
          lastCompatibilityErrors = compatibility.errors
          continue
        }

        const cpuInState = products.find((p) => p.role === 'CPU')
        const mbInState = products.find((p) => p.role === 'MAINBOARD')
        if (cpuInState && mbInState) {
          const powerDelivery = evaluateCpuMainboardPowerDelivery(cpuInState, mbInState)
          if (powerDelivery.status === 'incompatible') {
            lastCompatibilityErrors = [powerDelivery.reason ?? 'Mainboard không đủ khả năng cấp điện cho CPU đã chọn.']
            continue
          }
        }

        if (
          role === 'CPU'
          && !activeRoles.includes('COOLER')
          && !ownedByRole.has('COOLER')
          && !requirements.requiredCpuModel
          && hasCoolersInCatalog
        ) {
          const cpuTdp = specificationValue(candidate, 'tdp')
          if ((typeof cpuTdp === 'number' && cpuTdp >= 105) || /\b(?:i[579]-?\d{4,5}k[fs]?|ryzen\s+[79]\s+\d{4}x3?d?)\b/i.test(candidate.name)) {
            continue
          }
        }

        if (role === 'PSU') {
          const psuWattage = specificationValue(candidate, 'wattage')
          if (typeof psuWattage === 'number' && compatibility.recommendedPSU > 0 && psuWattage < compatibility.recommendedPSU) {
            lastCompatibilityErrors = [`Công suất PSU (${psuWattage} W) thấp hơn mức khuyến nghị (${compatibility.recommendedPSU} W).`]
            continue
          }
        }

        if (role === 'MONITOR') {
          const gpuInState = products.find((p) => p.role === 'GPU')
          const monitorMatch = isMonitorCompatibleWithGpu(candidate, gpuInState, requirements)
          if (!monitorMatch.compatible) {
            lastCompatibilityErrors = [monitorMatch.reason ?? 'Màn hình không tương thích với GPU đã chọn.']
            continue
          }
        }

        const payable = statePayable(products, ownedIds)
        const isMatch = candidate.role === 'CPU' && requirements.requiredCpuModel
          ? matchesModel(candidate, requirements.requiredCpuModel)
          : false
        nextStates.push({
          products,
          score: scoreBuildState(products, payable, requirements.budgetVnd, requirements),
          payable,
          hasRequiredCpu: state.hasRequiredCpu || isMatch,
        })
      }
    }

    if (nextStates.length === 0) {
      return createResult(
        'no_compatible_build',
        requirements.budgetVnd,
        [],
        ownedIds,
        [],
        lastCompatibilityErrors.length > 0
          ? lastCompatibilityErrors
          : [`Không tìm được sản phẩm phù hợp cho vai trò ${role}.`],
        [],
      )
    }

    const minRemainingCost = searchRoles
      .slice(roleIndex + 1)
      .reduce((sum, remainingRole) => sum + (minCostByRole.get(remainingRole) ?? 0), 0)
    states = pruneStates(nextStates, requirements.budgetVnd, hasCpuRequirement, minRemainingCost)
  }

  const requiredRolesFinal = [...new Set([...activeRoles, ...ownedByRole.keys()])]
  const completeStates = states
    .filter((state) => requiredRolesFinal.every((role) =>
      state.products.some((product) => product.role === role),
    ))
  const withinBudgetStates = completeStates.filter((state) => state.payable <= requirements.budgetVnd)

  let chosen: BuildState | undefined
  if (hasCpuRequirement && requiredCpuFoundInCatalog) {
    const matchedWithin = withinBudgetStates.filter((s) => s.hasRequiredCpu)
    if (matchedWithin.length > 0) {
      chosen = matchedWithin.sort((a, b) => b.score - a.score || b.payable - a.payable)[0]
    } else {
      const matchedOver = completeStates.filter((s) => s.hasRequiredCpu)
      if (matchedOver.length > 0) {
        chosen = matchedOver.sort((a, b) => a.payable - b.payable || b.score - a.score)[0]
      }
    }
  }

  if (!chosen) {
    chosen = withinBudgetStates.length > 0
      ? withinBudgetStates.sort((left, right) =>
        right.score - left.score || left.payable - right.payable,
      )[0]
      : completeStates.sort((left, right) =>
        left.payable - right.payable || right.score - left.score,
      )[0]
  }

  if (!chosen) {
    return createResult(
      'no_compatible_build',
      requirements.budgetVnd,
      [],
      ownedIds,
      [],
      lastCompatibilityErrors.length > 0
        ? lastCompatibilityErrors
        : ['Không tìm được tổ hợp tương thích từ các sản phẩm hiện có.'],
      [],
    )
  }

  const missingFromChosen = requiredRolesFinal.filter(
    (role) => !chosen.products.some((product) => product.role === role),
  )
  if (chosen.products.length === 0 || missingFromChosen.length > 0) {
    return createResult(
      'insufficient_catalog',
      requirements.budgetVnd,
      [],
      ownedIds,
      missingFromChosen,
      [`Catalog hiện không có đủ sản phẩm còn bán cho: ${missingFromChosen.join(', ')}.`],
      [],
    )
  }

  const compatibility = evaluateState(chosen.products, evaluate)
  if (!compatibility.compatible) {
    return createResult(
      'no_compatible_build',
      requirements.budgetVnd,
      [],
      ownedIds,
      [],
      compatibility.errors.length > 0
        ? compatibility.errors
        : ['Cấu hình được chọn không đạt kiểm tra tương thích.'],
      [],
    )
  }

  const notes = getCompatibilityNotes(chosen.products, compatibility)
  const status = chosen.payable <= requirements.budgetVnd ? 'recommended' : 'over_budget'

  const chosenMonitor = chosen.products.find((p) => p.role === 'MONITOR')
  const monitorNotes: string[] = []
  if (chosenMonitor) {
    const monSpecs = parseMonitorSpecs(chosenMonitor)
    if ((monSpecs.refreshRateHz ?? 0) >= 144) {
      monitorNotes.push(
        `Màn hình ${chosenMonitor.name} hỗ trợ tối đa ${monSpecs.resolutionTier ?? 'FHD'} ${monSpecs.refreshRateHz}Hz; FPS thực tế trong game phụ thuộc vào tựa game và thiết lập đồ họa.`,
      )
    }
  }

  const customWarnings = [...gpuFallbackNotes, ...notes.warnings, ...monitorNotes]
  if (requirements.requiredCpuModel && !requiredCpuFoundInCatalog) {
    customWarnings.unshift(
      `Không tìm thấy CPU "${requirements.requiredCpuModel}" còn hàng trong catalog. Đề xuất phương án thay thế:`,
    )
  } else if (requirements.requiredCpuModel && status === 'over_budget') {
    customWarnings.unshift(
      `Cấu hình yêu cầu CPU ${requirements.requiredCpuModel} có chi phí thấp nhất từ catalog là ${chosen.payable.toLocaleString()} đ (vượt ${(chosen.payable - requirements.budgetVnd).toLocaleString()} đ so với ngân sách ${requirements.budgetVnd.toLocaleString()} đ). Dưới đây là phương án thay thế trong ngân sách:`,
    )
  }

  let budgetExplanation: string | undefined
  const remainingBudget = Math.max(0, requirements.budgetVnd - chosen.payable)
  if (status === 'recommended' && remainingBudget >= 2000000) {
    budgetExplanation = `Cấu hình đã được tối ưu hiệu năng tốt nhất với các linh kiện tương thích hiện có trong catalog. Ngân sách còn dư ${remainingBudget.toLocaleString()} đ có thể dùng để nâng cấp thêm dung lượng ổ cứng NVMe, nâng RAM 64GB hoặc sắm thêm màn hình/gaming gear.`
  }

  const alternativeStates = withinBudgetStates
    .filter((state) => state !== chosen && state.products.some((product, index) =>
      product.id !== chosen.products[index]?.id,
    ))
    .sort((left, right) => right.score - left.score)
    .slice(0, 2)
    .map((state) => {
      const items = state.products.map((product) => makeLine(product, ownedIds.has(product.id)))
      return {
        items,
        ...summarizeBuild(items, requirements.budgetVnd),
        label: 'phương án thay thế',
      }
    })

  return {
    ...createResult(
      status,
      requirements.budgetVnd,
      chosen.products,
      ownedIds,
      [],
      customWarnings,
      notes.unverified,
    ),
    verified: notes.verified,
    alternatives: alternativeStates,
    requiredCpuMatched: hasCpuRequirement ? chosen.hasRequiredCpu : undefined,
    budgetExplanation,
  }
}
