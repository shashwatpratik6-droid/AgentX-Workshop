const assert = require('node:assert/strict');
const test = require('node:test');

const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function mixedCart() {
  return [
    { id: 1, name: 'Rice', hsn: '1006', price: 150, qty: 2 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 400, qty: 1 },
    { id: 3, name: 'Tea', hsn: '0902', price: 300, qty: 1 },
  ];
}

function billedOrder(db, items, coupon = '', status = 'completed') {
  return orders.add(db, {
    ...pricing.computeTotals(items, coupon),
    items,
    coupon,
    status,
    date: '05/12/2026',
  });
}

test('the printable invoice matches the amount billed and shows the billed GST by line and component', () => {
  const order = {
    id: 1009,
    items: [
      { name: 'Rice', hsn: '1006', price: 640, qty: 1 },
      { name: 'Ghee', hsn: '0405', price: 260, qty: 1 },
    ],
    coupon: 'WELCOME',
    subtotal: 900,
    discount: 45,
    tax: 60.04,
    total: 915.04,
  };

  const figures = invoice.computeInvoiceFigures(order);
  assert.equal(figures.total, 915.04);
  assert.equal(figures.discount, 45);
  assert.equal(figures.tax, 60.04);
  assert.equal(figures.cgst, 30.02);
  assert.equal(figures.sgst, 30.02);
  assert.deepEqual(
    figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]),
    [[5, 30.40], [12, 29.64]],
  );

  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">₹915\.04/);
  assert.match(html, /<td>CGST<\/td><td class="r">₹30\.02/);
  assert.match(html, /<td>SGST<\/td><td class="r">₹30\.02/);
  assert.match(html, /Line GST was reconstructed/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('billing apportions SAVE10 across the 5%, 12%, and 18% HSN slabs before GST', () => {
  const { lines, ...totals } = pricing.computeTotals(mixedCart(), 'SAVE10');

  assert.deepEqual(totals, {
    subtotal: 1000, discount: 100, taxable: 900,
    tax: 105.30, cgst: 52.65, sgst: 52.65, total: 1005.30,
  });
  assert.deepEqual(
    lines.map(({ gstPercent, gross, discount, taxable, tax, net }) =>
      ({ gstPercent, gross, discount, taxable, tax, net })),
    [
      { gstPercent: 5, gross: 300, discount: 30, taxable: 270, tax: 13.50, net: 283.50 },
      { gstPercent: 12, gross: 400, discount: 40, taxable: 360, tax: 43.20, net: 403.20 },
      { gstPercent: 18, gross: 300, discount: 30, taxable: 270, tax: 48.60, net: 318.60 },
    ],
  );
});

test('the printable invoice uses each HSN slab on the discounted amount', () => {
  const db = { nextOrderId: 1, orders: [] };
  const order = billedOrder(db, mixedCart(), 'SAVE10');
  const { rows, ...totals } = invoice.computeInvoiceFigures(order);

  assert.deepEqual(totals, {
    subtotal: 1000, discount: 100, tax: 105.30,
    cgst: 52.65, sgst: 52.65, total: 1005.30,
    hasLineGst: true, hasSavedLineGst: true, lineGstMismatch: false, totalMatches: true,
  });
  assert.deepEqual(
    rows.map(({ hsn, gstPercent, lineTax }) => ({ hsn, gstPercent, lineTax })),
    [
      { hsn: '1006', gstPercent: 5, lineTax: 13.50 },
      { hsn: '0405', gstPercent: 12, lineTax: 43.20 },
      { hsn: '0902', gstPercent: 18, lineTax: 48.60 },
    ],
  );

  const html = invoice.render(order);
  assert.match(html, /<th class="r">GST %<\/th><th class="r">GST Amt<\/th>/);
  assert.match(html, /<td class="r">12%<\/td><td class="r">₹43\.20<\/td>/);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹105\.30/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹1005\.30/);
  assert.doesNotMatch(html, /Line GST was reconstructed/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

const couponCases = [
  { coupon: 'SAVE10', price: 2000, rule: 'the percentage cap', discount: 150, tax: 333, total: 2183 },
  { coupon: 'FLAT50', price: 100, rule: 'the flat coupon minimum', discount: 0, tax: 18, total: 118 },
  { coupon: 'DIWALI20', price: 1000, rule: 'coupon expiry', discount: 0, tax: 180, total: 1180 },
];

for (const { coupon, price, rule, discount, tax, total } of couponCases) {
  test(`invoice fallback pricing respects ${rule} when saved amounts are absent`, () => {
    const items = [{ name: 'Tea', hsn: '0902', price, qty: 1 }];
    const figures = invoice.computeInvoiceFigures({ items, coupon });

    assert.equal(figures.discount, discount);
    assert.equal(figures.tax, tax);
    assert.equal(figures.total, total);
  });
}

test('the invoice interprets percentage, decimal, and zero GST rates like billing', () => {
  const items = [
    { name: 'Percent rate', price: 100, qty: 1, gstRate: 5 },
    { name: 'Decimal rate', price: 100, qty: 1, gstRate: 0.05 },
    { name: 'Zero rate', price: 100, qty: 1, gstRate: 0 },
  ];
  const bill = pricing.computeTotals(items);
  const figures = invoice.computeInvoiceFigures({ items });

  assert.deepEqual(bill.lines.map(({ gstPercent, tax }) => [gstPercent, tax]), [[5, 5], [5, 5], [0, 0]]);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [[5, 5], [5, 5], [0, 0]]);
  assert.equal(bill.total, 310);
  assert.equal(figures.total, 310);
});

test('invoice GST sums rounded line taxes just as billing does', () => {
  const items = [
    { name: 'First item', price: 0.03, qty: 1 },
    { name: 'Second item', price: 0.03, qty: 1 },
  ];
  const bill = pricing.computeTotals(items);
  const figures = invoice.computeInvoiceFigures({ items });

  assert.deepEqual(figures.rows.map(({ lineTax }) => lineTax), [0.01, 0.01]);
  assert.deepEqual([bill.tax, bill.cgst, bill.sgst, bill.total], [0.02, 0.01, 0.01, 0.08]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [0.02, 0.01, 0.01, 0.08]);
});

test('reconciliation agrees with billing on GST and discount even when the invoice total already matched', () => {
  const db = { nextOrderId: 1, orders: [] };
  const order = billedOrder(db, [{ name: 'Tea', hsn: '0902', price: 1000, qty: 1 }], 'SAVE10');
  const { mismatchCount, totalDelta, rows } = reports.getGstReconciliation(db);

  assert.equal(mismatchCount, 0);
  assert.equal(totalDelta, 0);
  assert.deepEqual(rows[0], {
    orderId: 1, date: '05/12/2026', customer: 'Walk-in', coupon: 'SAVE10',
    ledgerSubtotal: 1000, ledgerDiscount: 100, ledgerTax: 162, ledgerTotal: 1062,
    recalculatedSubtotal: 1000,
    invoiceDiscount: 100, invoiceTax: 162, invoiceTotal: 1062,
    delta: 0, discountMismatch: false, lineGstMismatch: false, matched: true,
  });
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('reconciliation skips cancelled orders and matches completed and pending invoices', () => {
  const db = { nextOrderId: 1, orders: [] };
  const tea = [{ name: 'Tea', hsn: '0902', price: 2000, qty: 1 }];
  billedOrder(db, mixedCart(), 'SAVE10');
  billedOrder(db, tea, 'SAVE10', 'pending');
  billedOrder(db, tea);
  billedOrder(db, mixedCart(), 'SAVE10', 'cancelled');

  const { totalChecked, mismatchCount, totalDelta, rows } = reports.getGstReconciliation(db);

  assert.equal(totalChecked, 3);
  assert.equal(mismatchCount, 0);
  assert.equal(totalDelta, 0);
  assert.deepEqual(
    rows.map(({ orderId, delta, matched }) => ({ orderId, delta, matched })),
    [
      { orderId: 1, delta: 0, matched: true },
      { orderId: 2, delta: 0, matched: true },
      { orderId: 3, delta: 0, matched: true },
    ],
  );
});

test('the invoice preserves recorded amounts when the original line GST cannot be recovered', () => {
  const order = {
    id: 1,
    items: [{ name: 'Tea', hsn: '0902', price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 0,
    total: 100,
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual([figures.discount, figures.tax, figures.cgst, figures.sgst, figures.total], [0, 0, 0, 0, 100]);
  assert.equal(figures.rows[0].lineTax, null);
  assert.equal(figures.rows[0].gstPercent, null);

  const html = invoice.render(order);
  assert.match(html, /<td class="r">&mdash;<\/td><td class="r">&mdash;<\/td>/);
  assert.match(html, /Line GST could not be determined from the saved order/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹100\.00/);
});

test('a historical invoice uses the recorded discount even after the coupon expires', () => {
  const order = {
    id: 1,
    items: [{ name: 'Tea', hsn: '0902', price: 1000, qty: 1 }],
    coupon: 'DIWALI20',
    subtotal: 1000,
    discount: 200,
    tax: 144,
    total: 944,
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.discount, 200);
  assert.equal(figures.rows[0].lineTax, 144);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
  assert.equal(reports.getGstReconciliation({ orders: [order] }).mismatchCount, 0);
});

test('new orders record the applied line GST for later invoice rendering', () => {
  const db = { nextOrderId: 1, orders: [] };
  const order = billedOrder(db, [
    { name: 'Rice', hsn: '1006', price: 100, qty: 1 },
    { name: 'Ghee', hsn: '0405', price: 200, qty: 1 },
  ]);

  assert.deepEqual(order.items.map(({ gstRate, gstTax }) => [gstRate, gstTax]), [[0.05, 5], [0.12, 24]]);

  // Model an order billed before the two HSN rates changed.
  order.items[0].gstRate = 0.12;
  order.items[0].gstTax = 12;
  order.items[1].gstRate = 0.05;
  order.items[1].gstTax = 10;
  order.tax = 22;
  order.total = 322;
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [[12, 12], [5, 10]]);
  assert.equal(figures.hasSavedLineGst, true);
  assert.equal(reports.getGstReconciliation(db).mismatchCount, 0);
});

test('reconciliation flags saved line GST discrepancies even when they offset', () => {
  const db = { nextOrderId: 1, orders: [] };
  const order = billedOrder(db, mixedCart(), 'SAVE10');
  order.items[0].gstTax = 12.50;
  order.items[1].gstTax = 44.20;

  const { mismatchCount, rows } = reports.getGstReconciliation(db);

  assert.equal(mismatchCount, 1);
  assert.equal(rows[0].delta, 0);
  assert.equal(rows[0].lineGstMismatch, true);
  assert.equal(rows[0].matched, false);
  assert.match(invoice.render(order), /The saved line GST differs from GST recalculated/);

  order.items[1].gstTax = 43.20;
  const html = invoice.render(order);
  assert.match(html, /Line GST could not be determined/);
  assert.match(html, /The saved line GST differs from GST recalculated/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹1005\.30/);
});

test('reconciliation flags impossible recorded discounts when GST and totals otherwise agree', () => {
  const items = [{ name: 'Tea', hsn: '0902', price: 100, qty: 1 }];
  const db = { orders: [
    { items, subtotal: 100, coupon: '', discount: 50, tax: 9, total: 59 },
    { items, subtotal: 100, coupon: 'WELCOME', discount: -10, tax: 19.80, total: 129.80 },
    { items, subtotal: 100, coupon: 'WELCOME', discount: 110, tax: -1.80, total: -11.80 },
    { items, subtotal: 100, coupon: '', discount: false, tax: 18, total: 118 },
    { items, subtotal: 100, coupon: '', discount: '', tax: 18, total: 118 },
  ] };

  const { mismatchCount, totalDelta, rows } = reports.getGstReconciliation(db);
  assert.equal(mismatchCount, 5);
  assert.equal(totalDelta, 0);
  assert.ok(rows.every(row => row.discountMismatch && !row.matched));
});

test('the invoice warns when the saved grand total differs from its displayed components', () => {
  const db = { nextOrderId: 1, orders: [] };
  const order = billedOrder(db, [{ name: 'Tea', hsn: '0902', price: 100, qty: 1 }]);
  order.total = 119;

  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">₹119\.00/);
  assert.match(html, /The saved total differs from the subtotal minus discount plus GST/);
  assert.doesNotMatch(html, /Line GST could not be determined/);
});

test('reconciliation independently flags recorded GST and total discrepancies and sums absolute variances', () => {
  const db = { nextOrderId: 1, orders: [] };
  const items = [{ name: 'Tea', hsn: '0902', price: 100, qty: 1 }];
  const taxAndTotalMismatch = billedOrder(db, items);
  taxAndTotalMismatch.tax = 16;
  taxAndTotalMismatch.total = 116;
  const totalMismatch = billedOrder(db, items);
  totalMismatch.total = 119;
  const taxOnlyMismatch = billedOrder(db, items);
  taxOnlyMismatch.tax = 17;
  const subtotalOnlyMismatch = billedOrder(db, items);
  subtotalOnlyMismatch.subtotal = 101;

  const { mismatchCount, totalDelta, rows } = reports.getGstReconciliation(db);

  assert.equal(mismatchCount, 4);
  assert.equal(totalDelta, 3);
  assert.deepEqual(
    rows.map(({ invoiceTax, delta, matched }) => ({ invoiceTax, delta, matched })),
    [
      { invoiceTax: 18, delta: 2, matched: false },
      { invoiceTax: 18, delta: -1, matched: false },
      { invoiceTax: 18, delta: 0, matched: false },
      { invoiceTax: 18, delta: 0, matched: false },
    ],
  );
  assert.equal(rows[3].ledgerSubtotal, 101);
  assert.equal(rows[3].recalculatedSubtotal, 100);
});
