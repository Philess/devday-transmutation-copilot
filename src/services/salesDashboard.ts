import type { SalesData, SalesLocation } from '../types/sales'
import type {
  ChannelSales,
  LocationSales,
  MonthlySales,
  ProductSales,
  SalesDashboardErrorCode,
  SalesDashboardFilters,
  SalesDashboardResult
} from '../types/salesDashboard'
import { lineTotalCents, UNREPRESENTABLE_AMOUNT_MESSAGE } from './money'

export class SalesDashboardError extends Error {
  readonly code: SalesDashboardErrorCode

  constructor(code: SalesDashboardErrorCode, message: string) {
    super(message)
    this.name = 'SalesDashboardError'
    this.code = code
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0

const isDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const timestamp = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
}

function requireData(condition: boolean): asserts condition {
  if (!condition) throw new SalesDashboardError('INVALID_DATA', 'Les données de vente sont invalides.')
}

function requirePositiveInteger(value: unknown): asserts value is number {
  requireData(typeof value === 'number' && Number.isInteger(value) && value > 0)
  if (!Number.isSafeInteger(value)) {
    throw new SalesDashboardError('UNREPRESENTABLE_AMOUNT', UNREPRESENTABLE_AMOUNT_MESSAGE)
  }
}

const add = (left: number, right: number): number => {
  const total = left + right
  if (!Number.isSafeInteger(total)) {
    throw new SalesDashboardError('UNREPRESENTABLE_AMOUNT', UNREPRESENTABLE_AMOUNT_MESSAGE)
  }
  return total
}

export function computeSalesDashboard(
  data: SalesData,
  filters: SalesDashboardFilters = {}
): SalesDashboardResult {
  if (!isRecord(filters)
    || (filters.startDate !== undefined && !isDate(filters.startDate))
    || (filters.endDate !== undefined && !isDate(filters.endDate))
    || (filters.startDate !== undefined && filters.endDate !== undefined && filters.startDate > filters.endDate)
    || (filters.channel !== undefined && filters.channel !== 'online' && filters.channel !== 'store')
    || (filters.locationId !== undefined && !isText(filters.locationId))) {
    throw new SalesDashboardError('INVALID_FILTER', 'Les filtres de vente sont invalides.')
  }

  requireData(isRecord(data) && Array.isArray(data.products) && Array.isArray(data.locations)
    && Array.isArray(data.customers) && Array.isArray(data.orders))
  const products = new Map<number, { name: string; category: string }>()
  for (const product of data.products) {
    requireData(isRecord(product) && Number.isSafeInteger(product.id)
      && isText(product.name) && isText(product.category) && !products.has(product.id))
    requirePositiveInteger(product.priceCents)
    products.set(product.id, product)
  }

  const locations = new Map<string, SalesLocation>()
  for (const location of data.locations) {
    requireData(isRecord(location) && isText(location.id) && isText(location.name)
      && (location.channel === 'online' || location.channel === 'store') && !locations.has(location.id))
    locations.set(location.id, location)
  }
  if (filters.locationId !== undefined && !locations.has(filters.locationId)) {
    throw new SalesDashboardError('INVALID_FILTER', 'Le point de vente est inconnu.')
  }

  const customers = new Map<string, string>()
  for (const customer of data.customers) {
    requireData(isRecord(customer) && isText(customer.id) && !customers.has(customer.id)
      && isDate(customer.joinedOn) && isText(customer.homeStoreId)
      && locations.get(customer.homeStoreId)?.channel === 'store'
      && typeof customer.region === 'string' && typeof customer.preferredCategory === 'string'
      && (customer.preferredChannel === 'online' || customer.preferredChannel === 'store'))
    customers.set(customer.id, customer.joinedOn)
  }

  const byLocation = new Map<string, LocationSales>()
  const byChannel = new Map<string, ChannelSales>()
  const topProducts = new Map<number, ProductSales>()
  const monthly = new Map<string, MonthlySales>()
  const orderIds = new Set<string>()
  let orderCount = 0
  let totalCents = 0

  for (const order of data.orders) {
    requireData(isRecord(order) && isText(order.id) && !orderIds.has(order.id) && isDate(order.date)
      && isText(order.customerId) && customers.has(order.customerId)
      && customers.get(order.customerId)! <= order.date
      && isText(order.locationId) && locations.has(order.locationId)
      && Array.isArray(order.lines) && order.lines.length > 0)
    orderIds.add(order.id)
    const location = locations.get(order.locationId)!
    const selected = (filters.startDate === undefined || order.date >= filters.startDate)
      && (filters.endDate === undefined || order.date <= filters.endDate)
      && (filters.channel === undefined || location.channel === filters.channel)
      && (filters.locationId === undefined || location.id === filters.locationId)
    const lineProductIds = new Set<number>()
    let orderCents = 0
    let listOrderCents = 0

    for (const line of order.lines) {
      requireData(isRecord(line) && isRecord(line.product) && Number.isSafeInteger(line.product.id)
        && products.has(line.product.id) && !lineProductIds.has(line.product.id)
        && products.get(line.product.id)!.name === line.product.name
        && products.get(line.product.id)!.category === line.product.category
        && (line.promotionCode === null || typeof line.promotionCode === 'string'))
      lineProductIds.add(line.product.id)
      requirePositiveInteger(line.quantity)
      requirePositiveInteger(line.unitPriceCents)
      requirePositiveInteger(line.listUnitPriceCents)
      requireData(line.unitPriceCents <= line.listUnitPriceCents)
      let cents: number
      try {
        cents = lineTotalCents(line)
        listOrderCents = add(listOrderCents, lineTotalCents({
          quantity: line.quantity,
          unitPriceCents: line.listUnitPriceCents
        }))
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
        throw new SalesDashboardError('UNREPRESENTABLE_AMOUNT', UNREPRESENTABLE_AMOUNT_MESSAGE)
      }
      orderCents = add(orderCents, cents)
      if (selected) {
        const product = topProducts.get(line.product.id) ?? {
          productId: line.product.id,
          productName: line.product.name,
          category: line.product.category,
          quantity: 0,
          totalCents: 0
        }
        product.quantity = add(product.quantity, line.quantity)
        product.totalCents = add(product.totalCents, cents)
        topProducts.set(product.productId, product)
      }
    }

    if (!selected) continue
    orderCount = add(orderCount, 1)
    totalCents = add(totalCents, orderCents)
    const locationSales = byLocation.get(location.id) ?? {
      locationId: location.id,
      locationName: location.name,
      channel: location.channel,
      orderCount: 0,
      totalCents: 0
    }
    locationSales.orderCount = add(locationSales.orderCount, 1)
    locationSales.totalCents = add(locationSales.totalCents, orderCents)
    byLocation.set(location.id, locationSales)
    const channelSales = byChannel.get(location.channel) ?? {
      channel: location.channel, orderCount: 0, totalCents: 0
    }
    channelSales.orderCount = add(channelSales.orderCount, 1)
    channelSales.totalCents = add(channelSales.totalCents, orderCents)
    byChannel.set(location.channel, channelSales)
    const month = order.date.slice(0, 7)
    const monthSales = monthly.get(month) ?? { month, orderCount: 0, totalCents: 0 }
    monthSales.orderCount = add(monthSales.orderCount, 1)
    monthSales.totalCents = add(monthSales.totalCents, orderCents)
    monthly.set(month, monthSales)
  }

  // Integer division avoids a floating-point rounding error near the safe-integer limit.
  const averageOrderCents = orderCount === 0 ? null
    : Number((BigInt(totalCents) + BigInt(orderCount) / 2n) / BigInt(orderCount))
  return {
    kpis: { orderCount, totalCents, averageOrderCents },
    byLocation: [...byLocation.values()],
    byChannel: [...byChannel.values()],
    topProducts: [...topProducts.values()]
      .sort((left, right) => right.totalCents - left.totalCents
        || right.quantity - left.quantity || left.productId - right.productId)
      .slice(0, 10),
    monthly: [...monthly.values()].sort((left, right) => left.month.localeCompare(right.month))
  }
}
