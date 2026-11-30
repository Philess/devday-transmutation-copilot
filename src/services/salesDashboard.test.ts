import { describe, expect, it } from 'vitest'
import { createDemoSales } from '../data/sales'
import type { Product } from '../types/product'
import type { OrderLine, SalesData, SalesOrder } from '../types/sales'
import type { SalesDashboardFilters } from '../types/salesDashboard'
import { computeSalesDashboard, SalesDashboardError } from './salesDashboard'

const product = (id = 1): Product => ({
  id, name: `Produit ${id}`, category: 'Alchimie', description: '',
  priceCents: 9999, supplier: '', origin: '', status: '', illustration: '',
  imageAlt: '', saleStartDate: '2025-01-01', themes: []
})

const line = (id = 1, quantity = 1, unitPriceCents = 100): OrderLine => ({
  product: { id, name: product(id).name, category: 'Alchimie' },
  quantity, unitPriceCents, listUnitPriceCents: unitPriceCents + 100, promotionCode: 'DEMO'
})

const order = (id: string, date: string, locationId = 'portal', lines = [line()]): SalesOrder => ({
  id, date, locationId, customerId: 'customer', lines
})

const manualData = (): SalesData => ({
  products: [product(1), product(2)],
  locations: [
    { id: 'portal', name: 'Portail', channel: 'online' },
    { id: 'shop', name: 'Boutique', channel: 'store' }
  ],
  customers: [{
    id: 'customer', region: 'Fictive', homeStoreId: 'shop', joinedOn: '2024-01-01',
    preferredCategory: 'Alchimie', preferredChannel: 'store'
  }],
  orders: [
    order('later', '2025-04-01', 'shop', [line(1, 1, 200)]),
    order('start', '2025-03-01', 'portal', [line(1, 2, 75), line(2, 1, 50)]),
    order('end', '2025-03-31', 'shop', [line(2, 3, 80)])
  ]
})

const expectCode = (action: () => unknown, code: SalesDashboardError['code']) => {
  expect(action).toThrow(SalesDashboardError)
  expect(action).toThrow(expect.objectContaining({ code }))
}

describe('sales dashboard calculations', () => {
  it('reconciles March against the independent fixture reference', () => {
    const result = computeSalesDashboard(createDemoSales(), { startDate: '2025-03-01', endDate: '2025-03-31' })
    expect(result.kpis).toEqual({ orderCount: 55, totalCents: 646092, averageOrderCents: 11747 })
    expect(result.monthly).toEqual([{ month: '2025-03', orderCount: 55, totalCents: 646092 }])
    for (const groups of [result.byLocation, result.byChannel]) {
      expect(groups.reduce((sum, group) => sum + group.totalCents, 0)).toBe(646092)
      expect(groups.reduce((sum, group) => sum + group.orderCount, 0)).toBe(55)
    }
  })

  it('uses discounted historical prices, location channels and chronological UTC months without mutation', () => {
    const data = manualData()
    const before = structuredClone(data)
    const filters = { startDate: '2025-03-01', endDate: '2025-04-01' }
    const result = computeSalesDashboard(data, filters)
    expect(result).toEqual({
      kpis: { orderCount: 3, totalCents: 640, averageOrderCents: 213 },
      byLocation: [
        { locationId: 'shop', locationName: 'Boutique', channel: 'store', orderCount: 2, totalCents: 440 },
        { locationId: 'portal', locationName: 'Portail', channel: 'online', orderCount: 1, totalCents: 200 }
      ],
      byChannel: [
        { channel: 'store', orderCount: 2, totalCents: 440 },
        { channel: 'online', orderCount: 1, totalCents: 200 }
      ],
      topProducts: [
        { productId: 1, productName: 'Produit 1', category: 'Alchimie', quantity: 3, totalCents: 350 },
        { productId: 2, productName: 'Produit 2', category: 'Alchimie', quantity: 4, totalCents: 290 }
      ],
      monthly: [
        { month: '2025-03', orderCount: 2, totalCents: 440 },
        { month: '2025-04', orderCount: 1, totalCents: 200 }
      ]
    })
    result.topProducts[0]!.productName = 'Autre'
    expect(data).toEqual(before)
    expect(filters).toEqual({ startDate: '2025-03-01', endDate: '2025-04-01' })
  })

  it.each<[SalesDashboardFilters, number, number]>([
    [{ startDate: '2025-03-01', endDate: '2025-03-31' }, 2, 440],
    [{ startDate: '2025-03-31', endDate: '2025-03-31' }, 1, 240],
    [{ startDate: '2025-04-01' }, 1, 200],
    [{ endDate: '2025-03-01' }, 1, 200],
    [{ channel: 'online' }, 1, 200],
    [{ locationId: 'shop' }, 2, 440],
    [{ startDate: '2025-03-01', endDate: '2025-03-31', channel: 'store', locationId: 'shop' }, 1, 240]
  ])('combines inclusive filters %j', (filters, orderCount, totalCents) => {
    const result = computeSalesDashboard(manualData(), filters)
    expect(result.kpis).toMatchObject({ orderCount, totalCents })
    for (const groups of [result.byLocation, result.byChannel, result.monthly]) {
      expect(groups.reduce((sum, group) => sum + group.totalCents, 0)).toBe(totalCents)
      expect(groups.reduce((sum, group) => sum + group.orderCount, 0)).toBe(orderCount)
    }
    expect(result.topProducts.reduce((sum, item) => sum + item.totalCents, 0)).toBe(totalCents)
  })

  it.each<SalesDashboardFilters>([
    { channel: 'online', locationId: 'shop' },
    { startDate: '2026-01-01' },
    { endDate: '2024-12-31' }
  ])('returns an explicit empty result for %j', filters => {
    expect(computeSalesDashboard(manualData(), filters)).toEqual({
      kpis: { orderCount: 0, totalCents: 0, averageOrderCents: null },
      byLocation: [], byChannel: [], topProducts: [], monthly: []
    })
  })

  it('accepts empty data and a real leap day', () => {
    expect(computeSalesDashboard({ products: [], locations: [], customers: [], orders: [] }).kpis)
      .toEqual({ orderCount: 0, totalCents: 0, averageOrderCents: null })
    const data = manualData()
    data.orders = [order('leap', '2024-02-29')]
    expect(computeSalesDashboard(data, { startDate: '2024-02-29', endDate: '2024-02-29' }).kpis.orderCount).toBe(1)
  })

  it('includes locally supplied demonstration orders without loading storage or restricting seed dates', () => {
    const data = manualData()
    data.orders.push(order('local', '2026-11-30', 'portal', [line(1, 2, 123)]))
    expect(computeSalesDashboard(data, { startDate: '2026-11-30' }).kpis)
      .toEqual({ orderCount: 1, totalCents: 246, averageOrderCents: 246 })
  })

  it('takes ten products by revenue, quantity and then numeric identifier', () => {
    const data = manualData()
    data.products = Array.from({ length: 12 }, (_, index) => product(index + 1))
    data.orders = [order('ranking', '2025-03-01', 'portal', [
      line(12, 1, 1000), line(11, 3, 100), line(10, 2, 150),
      ...Array.from({ length: 9 }, (_, index) => line(9 - index, 2, 150))
    ])]
    expect(computeSalesDashboard(data).topProducts.map(item => item.productId))
      .toEqual([12, 11, 1, 2, 3, 4, 5, 6, 7, 8])
  })

  it.each([
    [1, 2, 2], [1, 1, 1], [1, 4, 3],
    [4503599627370496, 4503599627370495, 4503599627370496]
  ])('rounds average of %i and %i to %i, including half cents upward', (first, second, expected) => {
    const data = manualData()
    const firstLine = line(1, 1, first)
    const secondLine = line(1, 1, second)
    firstLine.listUnitPriceCents = first
    secondLine.listUnitPriceCents = second
    data.orders = [
      order('one', '2025-03-01', 'portal', [firstLine]),
      order('two', '2025-03-02', 'portal', [secondLine])
    ]
    expect(computeSalesDashboard(data).kpis.averageOrderCents).toBe(expected)
  })

  it('does not round a large average up because floating-point division lost a fraction', () => {
    const data = manualData()
    data.orders = [3_002_399_751_580_330, 3_002_399_751_580_330, 3_002_399_751_580_331]
      .map((price, index) => {
        const item = line(1, 1, price)
        item.listUnitPriceCents = price
        return order(`large-${index}`, '2025-03-01', 'portal', [item])
      })
    expect(computeSalesDashboard(data).kpis).toEqual({
      orderCount: 3, totalCents: Number.MAX_SAFE_INTEGER, averageOrderCents: 3_002_399_751_580_330
    })
  })

  it.each<SalesDashboardFilters>([
    { startDate: '2025-02-29' }, { endDate: '2025-04-31' }, { startDate: '2025-3-01' },
    { endDate: '2025-03-31T23:59:59Z' }, { startDate: '' },
    { startDate: '2025-04-01', endDate: '2025-03-31' }, { locationId: 'missing' }, { locationId: '' }
  ])('rejects invalid filters %j', filters => {
    expectCode(() => computeSalesDashboard(manualData(), filters), 'INVALID_FILTER')
  })

  it.each([
    ['unknown channel', { channel: 'retail' }], ['null filters', null], ['non-string date', { startDate: 42 }]
  ])('rejects malformed runtime filters: %s', (_label, filters) => {
    // Untrusted JavaScript callers are not constrained by the TypeScript signature.
    // @ts-expect-error Deliberately malformed runtime filters.
    expectCode(() => computeSalesDashboard(manualData(), filters), 'INVALID_FILTER')
  })

  it.each<[string, (data: SalesData) => void]>([
    ['duplicate products', data => { data.products.push(data.products[0]!) }],
    ['duplicate locations', data => { data.locations.push(data.locations[0]!) }],
    ['duplicate customers', data => { data.customers.push(data.customers[0]!) }],
    ['unknown home store', data => { data.customers[0]!.homeStoreId = 'missing' }],
    ['portal as home store', data => { data.customers[0]!.homeStoreId = 'portal' }],
    ['duplicate orders', data => { data.orders.push(data.orders[0]!) }],
    ['unknown customer', data => { data.orders[0]!.customerId = 'missing' }],
    ['future customer', data => { data.customers[0]!.joinedOn = '2026-01-01' }],
    ['unknown location', data => { data.orders[0]!.locationId = 'missing' }],
    ['invalid date', data => { data.orders[0]!.date = '2025-02-30' }],
    ['empty lines', data => { data.orders[0]!.lines = [] }],
    ['duplicate lines', data => { data.orders[0]!.lines.push(data.orders[0]!.lines[0]!) }],
    ['unknown product', data => { data.orders[0]!.lines[0]!.product.id = 42 }],
    ['inconsistent product', data => { data.orders[0]!.lines[0]!.product.name = 'Inconnu' }],
    ['negative quantity', data => { data.orders[0]!.lines[0]!.quantity = -1 }],
    ['fractional quantity', data => { data.orders[0]!.lines[0]!.quantity = 1.5 }],
    ['zero historical price', data => { data.orders[0]!.lines[0]!.unitPriceCents = 0 }],
    ['fractional historical price', data => { data.orders[0]!.lines[0]!.unitPriceCents = 1.5 }],
    ['non-finite price', data => { data.orders[0]!.lines[0]!.unitPriceCents = Infinity }],
    ['price above historical list', data => { data.orders[0]!.lines[0]!.listUnitPriceCents = 1 }]
  ])('rejects %s even outside the selected period', (_label, mutate) => {
    const data = manualData()
    mutate(data)
    expectCode(() => computeSalesDashboard(data, { endDate: '2025-03-01' }), 'INVALID_DATA')
  })

  it('reports malformed runtime data rather than leaking TypeError', () => {
    // @ts-expect-error Deliberately malformed runtime data.
    expectCode(() => computeSalesDashboard(null), 'INVALID_DATA')
    const data = manualData()
    // @ts-expect-error Deliberately malformed runtime order.
    data.orders[0] = null
    expectCode(() => computeSalesDashboard(data), 'INVALID_DATA')
    // @ts-expect-error Deliberately malformed runtime line.
    data.orders = [order('invalid-line', '2025-03-01', 'portal', [null])]
    expectCode(() => computeSalesDashboard(data), 'INVALID_DATA')
  })

  it.each<[string, (data: SalesData) => void]>([
    ['unsafe quantity', data => { data.orders[0]!.lines[0]!.quantity = Number.MAX_SAFE_INTEGER + 1 }],
    ['unsafe price', data => { data.orders[0]!.lines[0]!.unitPriceCents = Number.MAX_SAFE_INTEGER + 1 }],
    ['line multiplication', data => {
      data.orders[0]!.lines = [line(1, Number.MAX_SAFE_INTEGER, 2)]
    }],
    ['historical list multiplication', data => {
      const item = line(1, 2, 1)
      item.listUnitPriceCents = Number.MAX_SAFE_INTEGER
      data.orders[0]!.lines = [item]
    }],
    ['order addition', data => {
      const item = line(1, 1, Number.MAX_SAFE_INTEGER)
      item.listUnitPriceCents = item.unitPriceCents
      data.orders[0]!.lines = [item, line(2)]
    }],
    ['selected order totals', data => {
      data.orders = [order('one', '2025-03-01', 'portal', [line(1, 1, 5_000_000_000_000_000)]),
        order('two', '2025-04-01', 'shop', [line(2, 1, 5_000_000_000_000_000)])]
    }],
    ['product quantity addition', data => {
      const item = line(1, Number.MAX_SAFE_INTEGER, 1)
      item.listUnitPriceCents = 1
      data.orders = [order('one', '2025-03-01', 'portal', [item]),
        order('two', '2025-03-02', 'shop', [line(1, 1, 1)])]
    }]
  ])('rejects precision overflow in %s without returning partial results', (_label, mutate) => {
    const data = manualData()
    mutate(data)
    expectCode(() => computeSalesDashboard(data), 'UNREPRESENTABLE_AMOUNT')
  })

  it('rejects unsafe order arithmetic even when that order would be filtered out', () => {
    const data = manualData()
    data.orders[0]!.lines = [line(1, Number.MAX_SAFE_INTEGER, 2)]
    expectCode(() => computeSalesDashboard(data, { endDate: '2025-03-01' }), 'UNREPRESENTABLE_AMOUNT')
  })
})
