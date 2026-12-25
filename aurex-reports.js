/* ============================================================================
   AUREX POS v5.1 — ENTERPRISE AUDIT & FINANCIAL REPORTS SUITE (10 REPORTS)
   Zero-risk additive plugin for aurex_pos_v4.html via window.AurexBridge.
   Produces IFRS/SLFRS Audit-Ready A4 PDFs & Excel/CSV Ledgers for every audit.
   ============================================================================ */
(function () {
  'use strict';

  const B = () => window.AurexBridge;
  let activeMode = 'overview'; // 'overview' | 'hub'
  let activeReportKey = 'zreport';
  let rptPeriod = 'month';
  let zFloat = 0;
  let zCounted = '';

  const REPORT_LIST = [
    { key: 'zreport', title: 'Daily Z-Report & Cash Drawer', sub: 'End-of-day cash closure, float, over/short & cashier split', icon: 'fa-cash-register text-goldBright' },
    { key: 'pnl', title: 'Income Statement (P&L / Trading)', sub: 'Formal SLFRS P&L: Sales, COGS, Gross & Net Profit (No double-count)', icon: 'fa-scale-balanced text-emeraldAcc' },
    { key: 'sales_reg', title: 'Sales & Bill Audit Register', sub: 'Bill-by-bill ledger with Paid, Due, Voided & Revised flags', icon: 'fa-receipt text-gold' },
    { key: 'prod_sales', title: 'Product & Category Profit Report', sub: 'Item-wise qty, revenue, COGS, profit margin & category share', icon: 'fa-chart-column text-blue-400' },
    { key: 'stock_val', title: 'Closing Stock Valuation (Audit)', sub: 'Balance Sheet inventory at Cost & Retail, Low, Out & Dead stock', icon: 'fa-boxes-stacked text-amberAcc' },
    { key: 'ar_aging', title: 'Customer Credit & AR Aging', sub: 'Receivables aging buckets: 0-30, 31-60, 61-90 & 90+ days overdue', icon: 'fa-users-viewfinder text-crimsonAcc' },
    { key: 'cashflow', title: 'Cash Flow & Expense Breakdown', sub: 'Operating, Inventory Purchase & Loan Financing cash flows', icon: 'fa-money-bill-transfer text-emeraldAcc' },
    { key: 'tax_inv', title: 'Tax / VAT & Formal Invoices', sub: 'Tax invoices, quotations, VAT collected & corporate receivables', icon: 'fa-file-invoice-dollar text-purple-300' },
    { key: 'loans', title: 'Business Loans & Liabilities', sub: 'Balance Sheet debt schedule, interest, repaid & 30d obligations', icon: 'fa-landmark text-amberAcc' },
    { key: 'audit_exc', title: 'Audit Compliance & Exceptions', sub: 'Voided bills, revisions, high discounts & manager security logs', icon: 'fa-shield-halved text-crimsonAcc' }
  ];

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function dateRangeBounds() {
    const now = new Date();
    let fromStr = document.getElementById('arpt-from')?.value || todayISO();
    let toStr = document.getElementById('arpt-to')?.value || todayISO();
    if (rptPeriod === 'all') { fromStr = '2020-01-01'; toStr = todayISO(); }
    const fromTs = new Date(fromStr + 'T00:00:00').getTime();
    const toTs = new Date(toStr + 'T23:59:59').getTime();
    return { fromStr, toStr, fromTs, toTs };
  }

  function canSeeProfit() {
    if (window.AurexClientV5 && typeof window.AurexClientV5.hasPerm === 'function') {
      return window.AurexClientV5.hasPerm('seeProfit');
    }
    return true;
  }

  // ==================== CORE ACCOUNTING & AUDIT DATA ENGINE ====================
  function computeAuditDataset() {
    const st = B().getState();
    const { fromStr, toStr, fromTs, toTs } = dateRangeBounds();
    const inRange = (ts) => {
      const n = Number(ts || 0);
      return n >= fromTs && n <= toTs;
    };

    const allBills = (st.bills || []).filter(b => inRange(b.createdAt)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const validBills = allBills.filter(b => b.status !== 'Voided');
    const voidedBills = allBills.filter(b => b.status === 'Voided');
    const revisedBills = allBills.filter(b => b.isRevised);
    const highDiscBills = validBills.filter(b => Number(b.subtotal || 0) > 0 && (Number(b.discount || 0) / Number(b.subtotal)) >= 0.1);

    const periodTx = (st.transactions || []).filter(t => inRange(t.createdAt)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const periodLogs = (st.managerLogs || []).filter(l => inRange(l.createdAt));

    // Sales & COGS
    const grossSales = validBills.reduce((s, b) => s + Number(b.subtotal ?? b.total ?? 0), 0);
    const totalDiscounts = validBills.reduce((s, b) => s + Number(b.discount || 0), 0);
    const netSales = validBills.reduce((s, b) => s + Number(b.total || 0), 0);
    const totalCOGS = validBills.reduce((s, b) => s + Number(b.totalCost || 0), 0);
    const grossProfit = netSales - totalCOGS;
    const grossMarginPct = netSales > 0 ? (grossProfit / netSales) * 100 : 0;

    // Payment Mode & Cash Breakdown
    let cashSales = 0, partialCash = 0, creditCreated = 0;
    validBills.forEach(b => {
      const paid = Number(b.paidAmount ?? b.total ?? 0);
      const due = Number(b.dueAmount || 0);
      if (b.paymentMode === 'Cash' || (due <= 0 && b.status === 'Paid')) cashSales += paid;
      else if (paid > 0) partialCash += paid;
      creditCreated += due;
    });

    const loanCollectionsCash = periodTx.filter(t => t.type === 'loan_settlement' && !String(t.note || '').includes('Bank')).reduce((s, t) => s + Number(t.amount || 0), 0);
    const loanCollectionsBank = periodTx.filter(t => t.type === 'loan_settlement' && String(t.note || '').includes('Bank')).reduce((s, t) => s + Number(t.amount || 0), 0);
    const otherIncome = periodTx.filter(t => t.type === 'income').reduce((s, t) => s + Number(t.amount || 0), 0);

    // Expenses cleanly separated for IFRS/SLFRS P&L accuracy (No double-counting Stock Purchases with COGS!)
    const allExpenses = periodTx.filter(t => t.type === 'expense');
    const stockPurchaseOutflow = allExpenses.filter(e => e.category === 'Stock Purchase').reduce((s, e) => s + Number(e.amount || 0), 0);
    const loanRepayOutflow = allExpenses.filter(e => e.category === 'Loan & Leasing').reduce((s, e) => s + Number(e.amount || 0), 0);
    const operatingExpList = allExpenses.filter(e => e.category !== 'Stock Purchase');
    const operatingExpenses = operatingExpList.reduce((s, e) => s + Number(e.amount || 0), 0);
    const totalCashOutflow = allExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);

    const expByCat = {};
    allExpenses.forEach(e => {
      const c = e.category || 'Other';
      if (!expByCat[c]) expByCat[c] = { count: 0, amount: 0 };
      expByCat[c].count++;
      expByCat[c].amount += Number(e.amount || 0);
    });

    const opExpByCat = {};
    operatingExpList.forEach(e => {
      const c = e.category || 'Other';
      if (!opExpByCat[c]) opExpByCat[c] = { count: 0, amount: 0 };
      opExpByCat[c].count++;
      opExpByCat[c].amount += Number(e.amount || 0);
    });

    const netProfit = grossProfit + otherIncome - operatingExpenses;
    const netMarginPct = netSales > 0 ? (netProfit / netSales) * 100 : 0;

    // Cashier / Staff Breakdown
    const byCashier = {};
    validBills.forEach(b => {
      const who = b.createdByName || b.createdByUser || 'Main Counter';
      if (!byCashier[who]) byCashier[who] = { count: 0, sales: 0, paid: 0, due: 0, disc: 0 };
      byCashier[who].count++;
      byCashier[who].sales += Number(b.total || 0);
      byCashier[who].paid += Number(b.paidAmount ?? b.total ?? 0);
      byCashier[who].due += Number(b.dueAmount || 0);
      byCashier[who].disc += Number(b.discount || 0);
    });

    // Product & Category Sales Performance
    const prodMap = {};
    const catMap = {};
    const prodCatLookup = {};
    (st.products || []).forEach(p => { prodCatLookup[p.id] = p.category || 'General'; });

    validBills.forEach(b => {
      (b.items || []).forEach(it => {
        const key = it.id || it.name;
        const cat = it.isService ? 'Quick Services' : (prodCatLookup[it.id] || 'General');
        const qty = Number(it.qty || 0);
        const rev = Number(it.sellingPrice || 0) * qty;
        const cost = Number(it.costPrice || 0) * qty;
        if (!prodMap[key]) prodMap[key] = { name: it.name, sku: it.sku || (it.isService ? 'SVC' : ''), category: cat, qty: 0, rev: 0, cost: 0 };
        prodMap[key].qty += qty;
        prodMap[key].rev += rev;
        prodMap[key].cost += cost;

        if (!catMap[cat]) catMap[cat] = { qty: 0, rev: 0, cost: 0 };
        catMap[cat].qty += qty;
        catMap[cat].rev += rev;
        catMap[cat].cost += cost;
      });
    });

    const prodRows = Object.values(prodMap).map(r => ({
      ...r, profit: r.rev - r.cost, marginPct: r.rev > 0 ? ((r.rev - r.cost) / r.rev) * 100 : 0
    })).sort((a, b) => b.rev - a.rev);

    const catRows = Object.entries(catMap).map(([cat, v]) => ({
      category: cat, ...v, profit: v.rev - v.cost, sharePct: netSales > 0 ? (v.rev / netSales) * 100 : 0
    })).sort((a, b) => b.rev - a.rev);

    // Closing Stock Valuation (Snapshot as of Today)
    const products = st.products || [];
    const sold30Keys = new Set();
    const t30 = Date.now() - 30 * 86400000;
    (st.bills || []).filter(b => b.status !== 'Voided' && (b.createdAt || 0) >= t30).forEach(b => {
      (b.items || []).forEach(i => { sold30Keys.add(i.id); sold30Keys.add(i.name); });
    });

    let stockUnits = 0, stockCostVal = 0, stockRetailVal = 0;
    const lowStockItems = [], outStockItems = [], deadStockItems = [];
    products.forEach(p => {
      const q = Math.max(0, Number(p.stock || 0));
      const c = Number(p.costPrice || 0);
      const sp = Number(p.sellingPrice || 0);
      stockUnits += q;
      stockCostVal += q * c;
      stockRetailVal += q * sp;
      if (q <= 0) outStockItems.push(p);
      else if (q <= Number(p.lowStockAlert || 5)) lowStockItems.push(p);
      if (q > 0 && !sold30Keys.has(p.id) && !sold30Keys.has(p.name)) deadStockItems.push(p);
    });

    // Customer Receivables & Credit Aging (0-30, 31-60, 61-90, 90+ Days)
    const nowTs = Date.now();
    const agingBuckets = { b0_30: 0, b31_60: 0, b61_90: 0, b90plus: 0 };
    const debtors = (st.customers || []).filter(c => Number(c.balance || 0) > 0).map(c => {
      const bal = Number(c.balance || 0);
      // Determine age from oldest unsettled activity or last bill date
      const billEntries = (c.ledger || []).filter(l => l.type === 'bill' && Number(l.due || 0) > 0);
      const refTs = billEntries.length ? billEntries[0].date : (c.updatedAt || nowTs);
      const ageDays = Math.max(0, Math.floor((nowTs - Number(refTs || nowTs)) / 86400000));
      const bucket = ageDays <= 30 ? '0-30d' : ageDays <= 60 ? '31-60d' : ageDays <= 90 ? '61-90d' : '90+d';
      if (ageDays <= 30) agingBuckets.b0_30 += bal;
      else if (ageDays <= 60) agingBuckets.b31_60 += bal;
      else if (ageDays <= 90) agingBuckets.b61_90 += bal;
      else agingBuckets.b90plus += bal;
      return { ...c, bal, ageDays, bucket };
    }).sort((a, b) => b.bal - a.bal);
    const totalReceivables = debtors.reduce((s, c) => s + c.bal, 0);

    // Formal Invoices & Tax/VAT Summary
    const periodInvoices = (st.invoices || []).filter(inv => {
      const ts = inv.issueDate ? new Date(inv.issueDate + 'T12:00:00').getTime() : (inv.createdAt || 0);
      return inRange(ts);
    });
    const invOnly = periodInvoices.filter(i => i.docType !== 'Quotation');
    const quoteOnly = periodInvoices.filter(i => i.docType === 'Quotation');
    const invSubtotal = invOnly.reduce((s, i) => s + Number(i.subtotal || 0), 0);
    const invTaxTotal = invOnly.reduce((s, i) => s + Number(i.taxAmount || 0), 0);
    const invGrandTotal = invOnly.reduce((s, i) => s + Number(i.total || 0), 0);
    const invPaidTotal = invOnly.reduce((s, i) => s + Number(i.paidAmount || 0), 0);
    const invDueTotal = invOnly.reduce((s, i) => s + Number(i.dueAmount || 0), 0);

    // Business Loans & Liabilities
    const loans = st.bizLoans || [];
    const loanPrincipal = loans.reduce((s, l) => s + Number(l.principal || 0), 0);
    const loanInterest = loans.reduce((s, l) => s + Number(l.totalInterest || 0), 0);
    const loanPaid = loans.reduce((s, l) => s + Number(l.totalPaid || 0), 0);
    const loanRemaining = loans.reduce((s, l) => s + Number(l.remainingBalance || 0), 0);

    // Cash Drawer Expected (for Z-Report)
    const totalCashIn = cashSales + partialCash + loanCollectionsCash + otherIncome;
    const expectedDrawerCash = Number(zFloat || 0) + totalCashIn - totalCashOutflow;

    return {
      shop: st.settings || {},
      fromStr, toStr,
      allBills, validBills, voidedBills, revisedBills, highDiscBills, periodTx, periodLogs,
      grossSales, totalDiscounts, netSales, totalCOGS, grossProfit, grossMarginPct,
      cashSales, partialCash, creditCreated, loanCollectionsCash, loanCollectionsBank, otherIncome,
      stockPurchaseOutflow, loanRepayOutflow, operatingExpenses, totalCashOutflow, expByCat, opExpByCat,
      netProfit, netMarginPct, byCashier,
      prodRows, catRows,
      products, stockUnits, stockCostVal, stockRetailVal, lowStockItems, outStockItems, deadStockItems,
      debtors, totalReceivables, agingBuckets,
      periodInvoices, invOnly, quoteOnly, invSubtotal, invTaxTotal, invGrandTotal, invPaidTotal, invDueTotal,
      loans, loanPrincipal, loanInterest, loanPaid, loanRemaining,
      totalCashIn, expectedDrawerCash
    };
  }

  // ==================== UI INJECTION INTO #tab-accounts ====================
  function injectReportsUI() {
    const tabAcc = document.getElementById('tab-accounts');
    if (!tabAcc || document.getElementById('arpt-mode-switcher')) return;

    const switcher = document.createElement('div');
    switcher.id = 'arpt-mode-switcher';
    switcher.className = 'flex items-center gap-2 bg-card border border-borderDark rounded-2xl p-1.5';
    switcher.innerHTML = `
      <button type="button" id="armode-overview" onclick="AurexReports.setMode('overview')"
        class="flex-1 py-2 rounded-xl text-xs font-extrabold bg-gold text-obsidian transition flex items-center justify-center gap-1.5">
        <i class="fa-solid fa-chart-pie"></i> Dashboard
      </button>
      <button type="button" id="armode-hub" onclick="AurexReports.setMode('hub')"
        class="flex-1 py-2 rounded-xl text-xs font-extrabold text-gray-300 hover:text-white transition flex items-center justify-center gap-1.5">
        <i class="fa-solid fa-folder-tree text-gold"></i> Audit Reports (10)
      </button>
    `;

    const ovPane = document.createElement('div');
    ovPane.id = 'arpt-overview-pane';
    ovPane.className = 'space-y-3';
    while (tabAcc.firstChild) ovPane.appendChild(tabAcc.firstChild);

    const hubPane = document.createElement('div');
    hubPane.id = 'arpt-hub-pane';
    hubPane.className = 'hidden space-y-3';
    hubPane.innerHTML = `
      <!-- Complete Audit Pack Hero Banner -->
      <div class="bg-gradient-to-br from-card to-[#1e1b14] border border-gold/40 rounded-2xl p-3.5 space-y-2.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <h3 class="text-sm font-extrabold text-goldBright flex items-center gap-1.5"><i class="fa-solid fa-file-shield"></i> Complete Audit &amp; Tax Reporting Hub</h3>
            <p class="text-[10.5px] text-gray-300 mt-0.5">All 10 essential POS &amp; IFRS financial reports ready for auditors, banks &amp; tax filing.</p>
          </div>
          <button type="button" onclick="AurexReports.printCompleteAuditPack()" class="px-3 py-2 rounded-xl gold-gradient text-obsidian font-extrabold text-[11px] shrink-0 shadow active:scale-95 transition">
            <i class="fa-solid fa-book-bookmark mr-1"></i> Full Audit PDF
          </button>
        </div>

        <!-- Period Presets -->
        <div class="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5">
          <button type="button" id="arp-today" onclick="AurexReports.setPeriod('today')" class="px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-obsidian border border-borderDark text-gray-300 shrink-0">Today</button>
          <button type="button" id="arp-yesterday" onclick="AurexReports.setPeriod('yesterday')" class="px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-obsidian border border-borderDark text-gray-300 shrink-0">Yesterday</button>
          <button type="button" id="arp-week" onclick="AurexReports.setPeriod('week')" class="px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-obsidian border border-borderDark text-gray-300 shrink-0">7 Days</button>
          <button type="button" id="arp-month" onclick="AurexReports.setPeriod('month')" class="px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-gold text-obsidian shrink-0">This Month</button>
          <button type="button" id="arp-last_month" onclick="AurexReports.setPeriod('last_month')" class="px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-obsidian border border-borderDark text-gray-300 shrink-0">Last Month</button>
          <button type="button" id="arp-fy" onclick="AurexReports.setPeriod('fy')" class="px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-obsidian border border-gold/40 text-goldBright shrink-0">SL FY (Apr-Mar)</button>
          <button type="button" id="arp-all" onclick="AurexReports.setPeriod('all')" class="px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-obsidian border border-borderDark text-gray-300 shrink-0">All Time</button>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <input id="arpt-from" type="date" onchange="AurexReports.onCustomDate()" class="bg-obsidian border border-borderDark rounded-xl px-2.5 py-1.5 text-xs text-white" />
          <input id="arpt-to" type="date" onchange="AurexReports.onCustomDate()" class="bg-obsidian border border-borderDark rounded-xl px-2.5 py-1.5 text-xs text-white" />
        </div>
      </div>

      <!-- 10 Report Selector Cards -->
      <div class="grid grid-cols-2 gap-2" id="arpt-cards-grid"></div>

      <!-- Active Report Viewer Card -->
      <div class="bg-card border border-gold/30 rounded-2xl overflow-hidden">
        <div class="p-3 bg-obsidian/90 border-b border-borderDark flex items-center justify-between gap-2 flex-wrap">
          <div class="min-w-0">
            <h4 id="arpt-view-title" class="text-xs font-extrabold text-goldBright truncate">Report Preview</h4>
            <p id="arpt-view-period" class="text-[10px] text-gray-400 font-mono">-</p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" onclick="AurexReports.printActiveReport()" class="px-2.5 py-1.5 rounded-lg gold-gradient text-obsidian font-extrabold text-[10.5px]"><i class="fa-solid fa-print mr-1"></i>A4 PDF</button>
            <button type="button" onclick="AurexReports.exportActiveCSV()" class="px-2.5 py-1.5 rounded-lg bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-extrabold text-[10.5px]"><i class="fa-solid fa-file-csv mr-1"></i>Excel/CSV</button>
          </div>
        </div>
        <div id="arpt-view-body" class="p-3.5 text-xs space-y-3 overflow-x-auto"></div>
      </div>
    `;

    tabAcc.appendChild(switcher);
    tabAcc.appendChild(ovPane);
    tabAcc.appendChild(hubPane);

    // Render 10 selector cards
    renderCardsGrid();
    api.setPeriod('month');
  }

  function renderCardsGrid() {
    const grid = document.getElementById('arpt-cards-grid');
    if (!grid) return;
    grid.innerHTML = REPORT_LIST.map(r => {
      const act = r.key === activeReportKey;
      return `
        <button type="button" onclick="AurexReports.selectReport('${r.key}')" class="text-left p-2.5 rounded-2xl border ${act ? 'bg-gold/15 border-gold' : 'bg-card border-borderDark hover:border-gold/40'} transition active:scale-[0.98] space-y-1">
          <div class="flex items-center gap-1.5">
            <i class="fa-solid ${r.icon} text-xs shrink-0"></i>
            <span class="text-[11px] font-extrabold text-white leading-tight line-clamp-1">${r.title}</span>
          </div>
          <p class="text-[9.5px] text-gray-400 leading-snug line-clamp-2">${r.sub}</p>
        </button>`;
    }).join('');
  }

  // ==================== INDIVIDUAL REPORT RENDERERS (SCREEN) ====================
  function renderActiveReportScreen() {
    const body = document.getElementById('arpt-view-body');
    if (!body) return;
    const d = computeAuditDataset();
    const fmt = B().fmtRs;
    const fmtS = B().fmtShortRs || fmt;
    const meta = REPORT_LIST.find(x => x.key === activeReportKey) || REPORT_LIST[0];
    document.getElementById('arpt-view-title').textContent = meta.title;
    document.getElementById('arpt-view-period').textContent = `Period: ${d.fromStr} to ${d.toStr}`;
    const showProf = canSeeProfit();

    if (activeReportKey === 'zreport') {
      const countedNum = zCounted === '' ? null : Number(zCounted);
      const variance = countedNum === null ? null : (countedNum - d.expectedDrawerCash);
      const cashierRows = Object.entries(d.byCashier).map(([name, c]) => `
        <tr class="border-t border-borderDark/60"><td class="py-1.5 font-bold text-white">${esc(name)}</td><td class="text-center">${c.count}</td><td class="text-right">${fmt(c.sales)}</td><td class="text-right text-emeraldAcc">${fmt(c.paid)}</td><td class="text-right text-crimsonAcc">${fmt(c.due)}</td></tr>
      `).join('') || '<tr><td colspan="5" class="py-3 text-center text-gray-500">No sales in period</td></tr>';

      body.innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Net Sales (${d.validBills.length})</p><p class="font-extrabold text-white mt-0.5">${fmtS(d.netSales)}</p></div>
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Cash In Drawer</p><p class="font-extrabold text-emeraldAcc mt-0.5">${fmtS(d.totalCashIn)}</p></div>
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Cash Out / Exp</p><p class="font-extrabold text-crimsonAcc mt-0.5">${fmtS(d.totalCashOutflow)}</p></div>
          <div class="bg-obsidian border border-gold/40 rounded-xl p-2.5"><p class="text-[9.5px] text-gold">Expected Cash</p><p class="font-extrabold text-goldBright mt-0.5">${fmtS(d.expectedDrawerCash)}</p></div>
        </div>

        <div class="bg-obsidian border border-gold/30 rounded-xl p-3 space-y-2">
          <p class="text-[10.5px] font-extrabold uppercase text-gold">Cash Drawer Reconciliation (Over / Short Check)</p>
          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="text-[10px] text-gray-400 block mb-1">Opening Float (Rs.)</label>
              <input type="number" min="0" value="${zFloat}" oninput="AurexReports.setZCash('float', this.value)" class="w-full bg-card border border-borderDark rounded-lg px-2.5 py-1.5 text-xs text-white font-bold" />
            </div>
            <div>
              <label class="text-[10px] text-gray-400 block mb-1">Physical Cash Counted (Rs.)</label>
              <input type="number" min="0" value="${zCounted}" placeholder="Enter counted cash" oninput="AurexReports.setZCash('counted', this.value)" class="w-full bg-card border border-borderDark rounded-lg px-2.5 py-1.5 text-xs text-goldBright font-bold" />
            </div>
          </div>
          ${variance !== null ? `<div class="p-2 rounded-lg text-center font-extrabold ${Math.abs(variance) < 1 ? 'bg-emeraldAcc/15 text-emeraldAcc' : variance > 0 ? 'bg-blue-500/15 text-blue-300' : 'bg-crimsonAcc/20 text-crimsonAcc'}">
            ${Math.abs(variance) < 1 ? '✅ CASH DRAWER BALANCED EXACTLY (Rs. 0.00 Variance)' : variance > 0 ? `ℹ️ CASH OVER BY +${fmt(variance)}` : `⚠️ CASH SHORT BY ${fmt(variance)}`}
          </div>` : ''}
        </div>

        <div class="bg-obsidian border border-borderDark rounded-xl p-3 space-y-1">
          <div class="flex justify-between"><span class="text-gray-400">Gross Sales</span><b>${fmt(d.grossSales)}</b></div>
          <div class="flex justify-between"><span class="text-gray-400">Less: Discounts Given</span><b class="text-amberAcc">- ${fmt(d.totalDiscounts)}</b></div>
          <div class="flex justify-between"><span class="text-gray-400">Voided Bills (${d.voidedBills.length})</span><b class="text-crimsonAcc">${fmt(d.voidedBills.reduce((s,b)=>s+Number(b.total||0),0))}</b></div>
          <div class="flex justify-between border-t border-borderDark pt-1"><span class="text-gray-400">Full Cash Sales</span><b class="text-emeraldAcc">${fmt(d.cashSales)}</b></div>
          <div class="flex justify-between"><span class="text-gray-400">Partial Cash Received</span><b class="text-emeraldAcc">${fmt(d.partialCash)}</b></div>
          <div class="flex justify-between"><span class="text-gray-400">Credit Sales Created (Unpaid)</span><b class="text-amberAcc">${fmt(d.creditCreated)}</b></div>
          <div class="flex justify-between"><span class="text-gray-400">Customer Loan Collections (Cash / Bank)</span><b>${fmt(d.loanCollectionsCash)} / ${fmt(d.loanCollectionsBank)}</b></div>
          <div class="flex justify-between"><span class="text-gray-400">Other Cash Income</span><b>${fmt(d.otherIncome)}</b></div>
        </div>

        <div>
          <p class="text-[10.5px] font-extrabold uppercase text-gray-400 mb-1.5">Cashier / Staff Shift Summary</p>
          <table class="w-full text-[11px]"><thead><tr class="text-gray-400 border-b border-borderDark"><th class="text-left pb-1">Staff</th><th class="text-center pb-1">Bills</th><th class="text-right pb-1">Sales</th><th class="text-right pb-1">Paid</th><th class="text-right pb-1">Credit</th></tr></thead><tbody>${cashierRows}</tbody></table>
        </div>`;
    } else if (activeReportKey === 'pnl') {
      if (!showProf) { body.innerHTML = '<div class="text-center py-8 text-crimsonAcc font-bold">Profit &amp; Loss access restricted for this user role.</div>'; return; }
      const opRows = Object.entries(d.opExpByCat).sort((a,b)=>b[1].amount-a[1].amount).map(([cat, v]) => `
        <div class="flex justify-between pl-3 text-gray-300"><span>• ${esc(cat)} (${v.count})</span><span>(${fmt(v.amount)})</span></div>`).join('') || '<div class="pl-3 text-gray-500">No operating expenses recorded</div>';

      body.innerHTML = `
        <div class="bg-obsidian border border-borderDark rounded-xl p-3 space-y-1.5">
          <div class="flex justify-between"><span class="text-gray-300">Gross Sales Revenue (${d.validBills.length} bills)</span><b class="text-white">${fmt(d.grossSales)}</b></div>
          <div class="flex justify-between"><span class="text-gray-400">Less: Sales Discounts</span><span class="text-amberAcc">(${fmt(d.totalDiscounts)})</span></div>
          <div class="flex justify-between border-t border-borderDark pt-1.5 font-extrabold text-white"><span>NET SALES REVENUE</span><span>${fmt(d.netSales)}</span></div>
          <div class="flex justify-between text-gray-300"><span>Less: Cost of Goods Sold (COGS)</span><span>(${fmt(d.totalCOGS)})</span></div>
          <div class="flex justify-between border-t border-borderDark pt-1.5 font-extrabold text-goldBright"><span>GROSS PROFIT (${d.grossMarginPct.toFixed(1)}% Margin)</span><span>${fmt(d.grossProfit)}</span></div>
          ${d.otherIncome > 0 ? `<div class="flex justify-between text-emeraldAcc"><span>Add: Other Operating Income</span><span>+ ${fmt(d.otherIncome)}</span></div>` : ''}
          <div class="pt-1.5 text-[10.5px] font-bold uppercase text-gray-400">Less: Operating Expenses (Excl. Stock Purchases)</div>
          ${opRows}
          <div class="flex justify-between border-t border-borderDark pt-1.5 font-bold text-crimsonAcc"><span>Total Operating Expenses</span><span>(${fmt(d.operatingExpenses)})</span></div>
          <div class="flex justify-between bg-gold/15 border border-gold/40 rounded-lg p-2.5 mt-2 text-sm font-black ${d.netProfit >= 0 ? 'text-emeraldAcc' : 'text-crimsonAcc'}">
            <span>NET OPERATING PROFIT (${d.netMarginPct.toFixed(1)}%)</span><span>${fmt(d.netProfit)}</span>
          </div>
          <p class="text-[10px] text-gray-400 pt-1">ℹ️ Note: Inventory Restocking Purchases (${fmt(d.stockPurchaseOutflow)}) are excluded from Operating Expenses to prevent COGS double-counting per SLFRS/IFRS standards.</p>
        </div>`;
    } else if (activeReportKey === 'sales_reg') {
      const rows = d.allBills.slice(0, 100).map(b => `
        <tr class="border-t border-borderDark/60 ${b.status==='Voided'?'opacity-50 line-through':''}">
          <td class="py-1.5 font-mono text-goldBright">${esc(b.billNo)}</td>
          <td class="py-1.5">${B().fmtShortDate ? B().fmtShortDate(b.createdAt) : ''}</td>
          <td class="py-1.5 truncate max-w-[100px]">${esc(b.customerName||'Walk-in')}</td>
          <td class="py-1.5 text-center">${esc(b.status||'Paid')}</td>
          <td class="py-1.5 text-right font-bold text-white">${fmtS(b.total)}</td>
          <td class="py-1.5 text-right text-crimsonAcc">${Number(b.dueAmount||0)>0?fmtS(b.dueAmount):'-'}</td>
        </tr>`).join('') || '<tr><td colspan="6" class="py-6 text-center text-gray-500">No bills in selected period</td></tr>';
      body.innerHTML = `
        <p class="text-[11px] text-gray-400">Showing ${Math.min(100, d.allBills.length)} of ${d.allBills.length} bills (Export CSV for complete itemized audit register).</p>
        <table class="w-full text-[11px]"><thead><tr class="text-gray-400 border-b border-borderDark"><th class="text-left pb-1">Bill #</th><th class="text-left pb-1">Date</th><th class="text-left pb-1">Customer</th><th class="text-center pb-1">Status</th><th class="text-right pb-1">Total</th><th class="text-right pb-1">Due</th></tr></thead><tbody>${rows}</tbody></table>`;
    } else if (activeReportKey === 'prod_sales') {
      const pRows = d.prodRows.slice(0, 60).map(r => `
        <tr class="border-t border-borderDark/60">
          <td class="py-1.5 font-semibold text-white">${esc(r.name)}<div class="text-[9.5px] text-gray-500">${esc(r.category)}</div></td>
          <td class="py-1.5 text-center font-bold">${r.qty}</td>
          <td class="py-1.5 text-right text-goldBright font-bold">${fmtS(r.rev)}</td>
          ${showProf ? `<td class="py-1.5 text-right text-emeraldAcc font-bold">${fmtS(r.profit)}</td><td class="py-1.5 text-right">${r.marginPct.toFixed(0)}%</td>` : ''}
        </tr>`).join('') || '<tr><td colspan="5" class="py-6 text-center text-gray-500">No items sold in period</td></tr>';
      const cRows = d.catRows.map(c => `
        <div class="flex justify-between bg-obsidian border border-borderDark rounded-lg px-2.5 py-1.5">
          <span class="font-bold text-white">${esc(c.category)} <span class="text-gray-400 font-normal">(${c.qty} qty)</span></span>
          <span class="font-extrabold text-goldBright">${fmtS(c.rev)} <span class="text-gray-400 font-normal">(${c.sharePct.toFixed(1)}%)</span></span>
        </div>`).join('');
      body.innerHTML = `
        <div class="space-y-1.5"><p class="text-[10px] font-extrabold uppercase text-gold">Category Sales Mix</p>${cRows || '<p class="text-gray-500">No category data</p>'}</div>
        <table class="w-full text-[11px] mt-2"><thead><tr class="text-gray-400 border-b border-borderDark"><th class="text-left pb-1">Product</th><th class="text-center pb-1">Qty</th><th class="text-right pb-1">Revenue</th>${showProf?'<th class="text-right pb-1">Profit</th><th class="text-right pb-1">Mgn</th>':''}</tr></thead><tbody>${pRows}</tbody></table>`;
    } else if (activeReportKey === 'stock_val') {
      const unreal = d.stockRetailVal - d.stockCostVal;
      const rows = [...d.products].sort((a,b)=>(Number(b.stock||0)*Number(b.costPrice||0))-(Number(a.stock||0)*Number(a.costPrice||0))).slice(0, 60).map(p => `
        <tr class="border-t border-borderDark/60">
          <td class="py-1.5 font-semibold text-white">${esc(p.name)}</td>
          <td class="py-1.5 text-center ${Number(p.stock||0)<=Number(p.lowStockAlert||5)?'text-crimsonAcc font-extrabold':''}">${p.stock||0}</td>
          ${showProf ? `<td class="py-1.5 text-right">${fmtS(Number(p.costPrice||0)*Number(p.stock||0))}</td>` : ''}
          <td class="py-1.5 text-right text-goldBright font-bold">${fmtS(Number(p.sellingPrice||0)*Number(p.stock||0))}</td>
        </tr>`).join('') || '<tr><td colspan="4" class="py-6 text-center text-gray-500">No products in inventory</td></tr>';
      body.innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">SKUs / Units</p><p class="font-extrabold text-white mt-0.5">${d.products.length} / ${d.stockUnits}</p></div>
          <div class="bg-obsidian border border-gold/40 rounded-xl p-2.5"><p class="text-[9.5px] text-gold">Closing Stock (Cost)</p><p class="font-extrabold text-goldBright mt-0.5">${showProf ? fmtS(d.stockCostVal) : 'Hidden'}</p></div>
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Retail Value</p><p class="font-extrabold text-emeraldAcc mt-0.5">${fmtS(d.stockRetailVal)}</p></div>
          <div class="bg-obsidian border border-crimsonAcc/30 rounded-xl p-2.5"><p class="text-[9.5px] text-crimsonAcc">Out / Low / Dead</p><p class="font-extrabold text-crimsonAcc mt-0.5">${d.outStockItems.length} / ${d.lowStockItems.length} / ${d.deadStockItems.length}</p></div>
        </div>
        ${showProf ? `<p class="text-[11px] text-gray-300">Expected Unrealized Gross Profit in Inventory: <b class="text-emeraldAcc">${fmt(unreal)}</b></p>` : ''}
        <table class="w-full text-[11px]"><thead><tr class="text-gray-400 border-b border-borderDark"><th class="text-left pb-1">Product</th><th class="text-center pb-1">Qty</th>${showProf?'<th class="text-right pb-1">Cost Val</th>':''}<th class="text-right pb-1">Retail Val</th></tr></thead><tbody>${rows}</tbody></table>`;
    } else if (activeReportKey === 'ar_aging') {
      const rows = d.debtors.map(c => `
        <tr class="border-t border-borderDark/60">
          <td class="py-1.5 font-bold text-white">${esc(c.name)}<div class="text-[9.5px] text-gray-400">${esc(c.phone||'')}</div></td>
          <td class="py-1.5 text-center"><span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold ${c.ageDays>60?'bg-crimsonAcc/20 text-crimsonAcc':c.ageDays>30?'bg-amberAcc/20 text-amberAcc':'bg-emeraldAcc/15 text-emeraldAcc'}">${c.bucket} (${c.ageDays}d)</span></td>
          <td class="py-1.5 text-right font-extrabold text-crimsonAcc">${fmt(c.bal)}</td>
        </tr>`).join('') || '<tr><td colspan="3" class="py-6 text-center text-emeraldAcc font-bold">Zero Outstanding Customer Receivables ✅</td></tr>';
      body.innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div class="bg-obsidian border border-emeraldAcc/30 rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">0–30 Days</p><p class="font-extrabold text-emeraldAcc mt-0.5">${fmtS(d.agingBuckets.b0_30)}</p></div>
          <div class="bg-obsidian border border-amberAcc/30 rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">31–60 Days</p><p class="font-extrabold text-amberAcc mt-0.5">${fmtS(d.agingBuckets.b31_60)}</p></div>
          <div class="bg-obsidian border border-crimsonAcc/30 rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">61–90 Days</p><p class="font-extrabold text-crimsonAcc mt-0.5">${fmtS(d.agingBuckets.b61_90)}</p></div>
          <div class="bg-obsidian border border-crimsonAcc/50 rounded-xl p-2.5"><p class="text-[9.5px] text-crimsonAcc font-bold">90+ Overdue</p><p class="font-extrabold text-crimsonAcc mt-0.5">${fmtS(d.agingBuckets.b90plus)}</p></div>
        </div>
        <p class="text-xs font-extrabold text-white">Total Receivables: <span class="text-crimsonAcc">${fmt(d.totalReceivables)}</span> (${d.debtors.length} clients)</p>
        <table class="w-full text-[11px]"><thead><tr class="text-gray-400 border-b border-borderDark"><th class="text-left pb-1">Customer</th><th class="text-center pb-1">Age Bucket</th><th class="text-right pb-1">Balance Due</th></tr></thead><tbody>${rows}</tbody></table>`;
    } else if (activeReportKey === 'cashflow') {
      const totalIn = d.cashSales + d.partialCash + d.loanCollectionsCash + d.loanCollectionsBank + d.otherIncome;
      const netCash = totalIn - d.totalCashOutflow;
      const catRows = Object.entries(d.expByCat).sort((a,b)=>b[1].amount-a[1].amount).map(([cat, v]) => `
        <tr class="border-t border-borderDark/60"><td class="py-1.5 font-bold text-white">${esc(cat)}</td><td class="text-center">${v.count}</td><td class="text-right text-crimsonAcc font-bold">${fmt(v.amount)}</td><td class="text-right text-gray-400">${d.totalCashOutflow>0?((v.amount/d.totalCashOutflow)*100).toFixed(1):0}%</td></tr>`).join('') || '<tr><td colspan="4" class="py-4 text-center text-gray-500">No expenses in period</td></tr>';
      body.innerHTML = `
        <div class="bg-obsidian border border-borderDark rounded-xl p-3 space-y-1">
          <div class="flex justify-between"><span class="text-gray-400">Total Cash &amp; Bank Inflows</span><b class="text-emeraldAcc">+ ${fmt(totalIn)}</b></div>
          <div class="flex justify-between"><span class="text-gray-400">Operating Expenses Paid</span><b class="text-crimsonAcc">- ${fmt(d.operatingExpenses - d.loanRepayOutflow)}</b></div>
          <div class="flex justify-between"><span class="text-gray-400">Inventory / Stock Purchases</span><b class="text-amberAcc">- ${fmt(d.stockPurchaseOutflow)}</b></div>
          <div class="flex justify-between"><span class="text-gray-400">Business Loan / Leasing Repayments</span><b class="text-crimsonAcc">- ${fmt(d.loanRepayOutflow)}</b></div>
          <div class="flex justify-between border-t border-borderDark pt-1.5 font-black text-sm ${netCash>=0?'text-emeraldAcc':'text-crimsonAcc'}"><span>NET CASH FLOW</span><span>${netCash>=0?'+':''}${fmt(netCash)}</span></div>
        </div>
        <table class="w-full text-[11px]"><thead><tr class="text-gray-400 border-b border-borderDark"><th class="text-left pb-1">Expense Category</th><th class="text-center pb-1">Entries</th><th class="text-right pb-1">Total</th><th class="text-right pb-1">%</th></tr></thead><tbody>${catRows}</tbody></table>`;
    } else if (activeReportKey === 'tax_inv') {
      const rows = d.periodInvoices.map(i => `
        <tr class="border-t border-borderDark/60">
          <td class="py-1.5 font-mono text-goldBright">${esc(i.invoiceNo)}<div class="text-[9.5px] text-gray-400">${esc(i.docType)}</div></td>
          <td class="py-1.5 font-semibold text-white">${esc(i.clientName)}</td>
          <td class="py-1.5 text-right">${fmtS(i.taxAmount||0)}</td>
          <td class="py-1.5 text-right font-bold text-white">${fmtS(i.total)}</td>
          <td class="py-1.5 text-right text-crimsonAcc">${Number(i.dueAmount||0)>0?fmtS(i.dueAmount):'Paid'}</td>
        </tr>`).join('') || '<tr><td colspan="5" class="py-6 text-center text-gray-500">No formal invoices/quotations in period</td></tr>';
      body.innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Invoices / Quotes</p><p class="font-extrabold text-white mt-0.5">${d.invOnly.length} / ${d.quoteOnly.length}</p></div>
          <div class="bg-obsidian border border-gold/40 rounded-xl p-2.5"><p class="text-[9.5px] text-gold">Tax / VAT Collected</p><p class="font-extrabold text-goldBright mt-0.5">${fmtS(d.invTaxTotal)}</p></div>
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Total Invoiced</p><p class="font-extrabold text-emeraldAcc mt-0.5">${fmtS(d.invGrandTotal)}</p></div>
          <div class="bg-obsidian border border-crimsonAcc/30 rounded-xl p-2.5"><p class="text-[9.5px] text-crimsonAcc">Unpaid Inv Due</p><p class="font-extrabold text-crimsonAcc mt-0.5">${fmtS(d.invDueTotal)}</p></div>
        </div>
        <table class="w-full text-[11px]"><thead><tr class="text-gray-400 border-b border-borderDark"><th class="text-left pb-1">Doc #</th><th class="text-left pb-1">Client</th><th class="text-right pb-1">VAT/Tax</th><th class="text-right pb-1">Total</th><th class="text-right pb-1">Due</th></tr></thead><tbody>${rows}</tbody></table>`;
    } else if (activeReportKey === 'loans') {
      const rows = d.loans.map(l => `
        <tr class="border-t border-borderDark/60">
          <td class="py-1.5 font-bold text-white">${esc(l.lender)}<div class="text-[9.5px] text-gray-400">${esc(l.name)} ${l.accountNo?'• '+esc(l.accountNo):''}</div></td>
          <td class="py-1.5 text-right">${fmtS(l.principal)}</td>
          <td class="py-1.5 text-right text-emeraldAcc">${fmtS(l.totalPaid)}</td>
          <td class="py-1.5 text-right font-extrabold text-crimsonAcc">${fmtS(l.remainingBalance)}</td>
        </tr>`).join('') || '<tr><td colspan="4" class="py-6 text-center text-gray-500">No business loans or leases recorded</td></tr>';
      body.innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Principal</p><p class="font-extrabold text-white mt-0.5">${fmtS(d.loanPrincipal)}</p></div>
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Total Interest</p><p class="font-extrabold text-amberAcc mt-0.5">${fmtS(d.loanInterest)}</p></div>
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Repaid to Date</p><p class="font-extrabold text-emeraldAcc mt-0.5">${fmtS(d.loanPaid)}</p></div>
          <div class="bg-obsidian border border-crimsonAcc/40 rounded-xl p-2.5"><p class="text-[9.5px] text-crimsonAcc font-bold">Net Liability</p><p class="font-extrabold text-crimsonAcc mt-0.5">${fmtS(d.loanRemaining)}</p></div>
        </div>
        <table class="w-full text-[11px]"><thead><tr class="text-gray-400 border-b border-borderDark"><th class="text-left pb-1">Lender / Facility</th><th class="text-right pb-1">Principal</th><th class="text-right pb-1">Repaid</th><th class="text-right pb-1">Balance</th></tr></thead><tbody>${rows}</tbody></table>`;
    } else if (activeReportKey === 'audit_exc') {
      const logRows = d.periodLogs.slice(0, 50).map(l => `
        <div class="bg-obsidian border border-borderDark rounded-xl p-2 text-[10.5px]">
          <div class="flex justify-between font-bold text-goldBright"><span>${esc((l.action||'').replace(/_/g,' '))} • ${esc(l.targetRef||'')}</span><span class="text-gray-400 font-normal">${B().fmtDate(l.createdAt)}</span></div>
          <p class="text-gray-300 mt-0.5">${esc(l.details||'')}${l.reason?' — Reason: '+esc(l.reason):''}</p>
        </div>`).join('') || '<p class="text-center text-emeraldAcc py-4 font-bold">Zero audit exceptions or unauthorized actions in this period ✅</p>';
      body.innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div class="bg-obsidian border border-crimsonAcc/30 rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Voided Bills</p><p class="font-extrabold text-crimsonAcc mt-0.5">${d.voidedBills.length}</p></div>
          <div class="bg-obsidian border border-amberAcc/30 rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Revised Bills</p><p class="font-extrabold text-amberAcc mt-0.5">${d.revisedBills.length}</p></div>
          <div class="bg-obsidian border border-gold/30 rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">High Disc (≥10%)</p><p class="font-extrabold text-goldBright mt-0.5">${d.highDiscBills.length}</p></div>
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Manager Logs</p><p class="font-extrabold text-white mt-0.5">${d.periodLogs.length}</p></div>
        </div>
        <div class="space-y-1.5">${logRows}</div>`;
    }
  }

  // ==================== A4 PRINT / PDF HTML GENERATORS ====================
  function a4Header(title, d) {
    const s = d.shop || {};
    return `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2.5px solid #0f172a;padding-bottom:10px;margin-bottom:14px;">
        <div>
          <h1 style="font-size:19px;font-weight:900;margin:0;text-transform:uppercase;">${esc(s.shopName || 'Aurex POS')}</h1>
          <p style="font-size:11px;color:#475569;margin:2px 0;">${esc(s.shopAddress || '')} ${s.shopPhone ? '• Tel: ' + esc(s.shopPhone) : ''}</p>
        </div>
        <div style="text-align:right;">
          <h2 style="font-size:13px;font-weight:800;margin:0;text-transform:uppercase;">${esc(title)}</h2>
          <p style="font-size:10.5px;color:#475569;margin:2px 0;">Period: <b>${d.fromStr}</b> to <b>${d.toStr}</b></p>
          <p style="font-size:9.5px;color:#64748b;margin:0;">Printed: ${B().fmtDate(Date.now())}</p>
        </div>
      </div>`;
  }

  function a4Footer() {
    return `
      <div style="display:flex;justify-content:space-between;margin-top:34px;font-size:10.5px;">
        <div style="width:42%;border-top:1px solid #334155;padding-top:6px;text-align:center;">Proprietor / Authorized Signatory &amp; Stamp</div>
        <div style="width:42%;border-top:1px solid #334155;padding-top:6px;text-align:center;">Accountant / Auditor Verification &amp; Date</div>
      </div>
      <p style="text-align:center;font-size:9px;color:#64748b;margin-top:14px;">Generated by Aurex POS Enterprise Audit Engine</p>`;
  }

  function buildSingleReportA4(key, d) {
    const fmt = B().fmtRs;
    const th = 'border:1px solid #cbd5e1;padding:6px;background:#f1f5f9;font-size:10.5px;';
    const td = 'border:1px solid #cbd5e1;padding:5px 6px;font-size:10.5px;';

    if (key === 'pnl') {
      const opRows = Object.entries(d.opExpByCat).sort((a,b)=>b[1].amount-a[1].amount).map(([c, v]) =>
        `<tr><td style="${td}padding-left:18px;">${esc(c)} (${v.count})</td><td style="${td}text-align:right;">(${fmt(v.amount)})</td></tr>`).join('');
      return `
        <h3 style="font-size:12px;font-weight:800;margin:10px 0 6px;">STATEMENT OF PROFIT OR LOSS (SLFRS / IFRS FORMAT)</h3>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;">
          <tr><td style="${td}font-weight:700;">Gross Sales Revenue (${d.validBills.length} Valid Bills)</td><td style="${td}text-align:right;font-weight:700;">${fmt(d.grossSales)}</td></tr>
          <tr><td style="${td}">Less: Sales Discounts</td><td style="${td}text-align:right;">(${fmt(d.totalDiscounts)})</td></tr>
          <tr style="background:#f8fafc;"><td style="${td}font-weight:800;">Net Sales Revenue</td><td style="${td}text-align:right;font-weight:800;">${fmt(d.netSales)}</td></tr>
          <tr><td style="${td}">Less: Cost of Goods Sold (COGS)</td><td style="${td}text-align:right;">(${fmt(d.totalCOGS)})</td></tr>
          <tr style="background:#f1f5f9;"><td style="${td}font-weight:800;">Gross Profit (${d.grossMarginPct.toFixed(1)}%)</td><td style="${td}text-align:right;font-weight:800;">${fmt(d.grossProfit)}</td></tr>
          ${d.otherIncome > 0 ? `<tr><td style="${td}">Add: Other Operating Income</td><td style="${td}text-align:right;">${fmt(d.otherIncome)}</td></tr>` : ''}
          <tr><td colspan="2" style="${th}font-weight:800;">Less: Operating Expenses (Stock Purchases ${fmt(d.stockPurchaseOutflow)} excluded to avoid COGS double-count)</td></tr>
          ${opRows || `<tr><td colspan="2" style="${td}color:#64748b;">No operating expenses recorded</td></tr>`}
          <tr><td style="${td}font-weight:700;">Total Operating Expenses</td><td style="${td}text-align:right;font-weight:700;">(${fmt(d.operatingExpenses)})</td></tr>
          <tr style="background:#0f172a;color:#fff;"><td style="border:1px solid #0f172a;padding:8px;font-weight:900;font-size:12px;">NET OPERATING PROFIT (${d.netMarginPct.toFixed(1)}%)</td><td style="border:1px solid #0f172a;padding:8px;text-align:right;font-weight:900;font-size:12px;">${fmt(d.netProfit)}</td></tr>
        </table>`;
    }
    if (key === 'zreport') {
      const cRows = Object.entries(d.byCashier).map(([n, c]) =>
        `<tr><td style="${td}">${esc(n)}</td><td style="${td}text-align:center;">${c.count}</td><td style="${td}text-align:right;">${fmt(c.sales)}</td><td style="${td}text-align:right;">${fmt(c.paid)}</td><td style="${td}text-align:right;">${fmt(c.due)}</td></tr>`).join('');
      return `
        <h3 style="font-size:12px;font-weight:800;margin:10px 0 6px;">DAILY Z-REPORT &amp; CASH REGISTER CLOSURE</h3>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;">
          <tr><td style="${td}">Opening Cash Float</td><td style="${td}text-align:right;">${fmt(zFloat)}</td></tr>
          <tr><td style="${td}">Full Cash Sales + Partial Cash Received</td><td style="${td}text-align:right;">${fmt(d.cashSales + d.partialCash)}</td></tr>
          <tr><td style="${td}">Customer Loan Collections (Cash / Bank)</td><td style="${td}text-align:right;">${fmt(d.loanCollectionsCash)} / ${fmt(d.loanCollectionsBank)}</td></tr>
          <tr><td style="${td}">Other Cash Income</td><td style="${td}text-align:right;">${fmt(d.otherIncome)}</td></tr>
          <tr><td style="${td}">Less: Total Cash Outflows &amp; Expenses</td><td style="${td}text-align:right;">(${fmt(d.totalCashOutflow)})</td></tr>
          <tr style="background:#f1f5f9;"><td style="${td}font-weight:900;">EXPECTED CASH IN DRAWER</td><td style="${td}text-align:right;font-weight:900;">${fmt(d.expectedDrawerCash)}</td></tr>
          ${zCounted !== '' ? `<tr><td style="${td}">Physical Cash Counted</td><td style="${td}text-align:right;font-weight:700;">${fmt(Number(zCounted))}</td></tr><tr><td style="${td}font-weight:800;">Cash Over / (Short) Variance</td><td style="${td}text-align:right;font-weight:800;">${fmt(Number(zCounted) - d.expectedDrawerCash)}</td></tr>` : ''}
        </table>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;"><thead><tr><th style="${th}text-align:left;">Cashier / Staff</th><th style="${th}">Bills</th><th style="${th}text-align:right;">Net Sales</th><th style="${th}text-align:right;">Collected</th><th style="${th}text-align:right;">Credit</th></tr></thead><tbody>${cRows}</tbody></table>`;
    }
    if (key === 'sales_reg') {
      const rows = d.allBills.map(b => `
        <tr><td style="${td}">${esc(b.billNo)}</td><td style="${td}">${B().fmtShortDate(b.createdAt)}</td><td style="${td}">${esc(b.customerName||'Walk-in')}</td><td style="${td}">${esc(b.status||'Paid')}</td><td style="${td}text-align:right;">${fmt(b.total)}</td><td style="${td}text-align:right;">${fmt(b.paidAmount??b.total)}</td><td style="${td}text-align:right;">${fmt(b.dueAmount||0)}</td></tr>`).join('');
      return `<h3 style="font-size:12px;font-weight:800;margin:10px 0 6px;">SALES &amp; BILL AUDIT REGISTER (${d.allBills.length} BILLS)</h3>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;"><thead><tr><th style="${th}text-align:left;">Bill #</th><th style="${th}text-align:left;">Date</th><th style="${th}text-align:left;">Customer</th><th style="${th}text-align:left;">Status</th><th style="${th}text-align:right;">Total</th><th style="${th}text-align:right;">Paid</th><th style="${th}text-align:right;">Due</th></tr></thead><tbody>${rows}</tbody></table>`;
    }
    if (key === 'prod_sales') {
      const rows = d.prodRows.map(r => `<tr><td style="${td}">${esc(r.name)}</td><td style="${td}">${esc(r.category)}</td><td style="${td}text-align:center;">${r.qty}</td><td style="${td}text-align:right;">${fmt(r.rev)}</td><td style="${td}text-align:right;">${fmt(r.cost)}</td><td style="${td}text-align:right;font-weight:700;">${fmt(r.profit)}</td></tr>`).join('');
      return `<h3 style="font-size:12px;font-weight:800;margin:10px 0 6px;">PRODUCT-WISE SALES &amp; PROFITABILITY</h3>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;"><thead><tr><th style="${th}text-align:left;">Product</th><th style="${th}text-align:left;">Category</th><th style="${th}">Qty</th><th style="${th}text-align:right;">Revenue</th><th style="${th}text-align:right;">COGS</th><th style="${th}text-align:right;">Profit</th></tr></thead><tbody>${rows}</tbody></table>`;
    }
    if (key === 'stock_val') {
      const rows = d.products.map(p => `<tr><td style="${td}">${esc(p.name)}</td><td style="${td}">${esc(p.sku||'-')}</td><td style="${td}text-align:center;">${p.stock||0}</td><td style="${td}text-align:right;">${fmt(p.costPrice)}</td><td style="${td}text-align:right;font-weight:700;">${fmt(Number(p.costPrice||0)*Number(p.stock||0))}</td><td style="${td}text-align:right;">${fmt(Number(p.sellingPrice||0)*Number(p.stock||0))}</td></tr>`).join('');
      return `<h3 style="font-size:12px;font-weight:800;margin:10px 0 6px;">CLOSING INVENTORY VALUATION SCHEDULE (AS OF ${todayISO()})</h3>
        <p style="font-size:11px;margin:0 0 8px;">Total SKUs: <b>${d.products.length}</b> | Total Units: <b>${d.stockUnits}</b> | <b>Closing Stock (Cost): ${fmt(d.stockCostVal)}</b> | Retail Value: <b>${fmt(d.stockRetailVal)}</b></p>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;"><thead><tr><th style="${th}text-align:left;">Item</th><th style="${th}text-align:left;">SKU</th><th style="${th}">Qty</th><th style="${th}text-align:right;">Unit Cost</th><th style="${th}text-align:right;">Total Cost</th><th style="${th}text-align:right;">Retail Value</th></tr></thead><tbody>${rows}</tbody></table>`;
    }
    if (key === 'ar_aging') {
      const rows = d.debtors.map(c => `<tr><td style="${td}">${esc(c.name)}</td><td style="${td}">${esc(c.phone||'-')}</td><td style="${td}text-align:center;">${c.bucket} (${c.ageDays}d)</td><td style="${td}text-right">${fmt(c.totalPurchases||0)}</td><td style="${td}text-align:right;font-weight:700;">${fmt(c.bal)}</td></tr>`).join('');
      return `<h3 style="font-size:12px;font-weight:800;margin:10px 0 6px;">ACCOUNTS RECEIVABLE (CUSTOMER CREDIT) AGING SCHEDULE</h3>
        <p style="font-size:11px;margin:0 0 8px;">0-30d: <b>${fmt(d.agingBuckets.b0_30)}</b> | 31-60d: <b>${fmt(d.agingBuckets.b31_60)}</b> | 61-90d: <b>${fmt(d.agingBuckets.b61_90)}</b> | 90+d: <b>${fmt(d.agingBuckets.b90plus)}</b> | <b>TOTAL: ${fmt(d.totalReceivables)}</b></p>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;"><thead><tr><th style="${th}text-align:left;">Customer</th><th style="${th}text-align:left;">Phone</th><th style="${th}">Aging</th><th style="${th}text-align:right;">Purchases</th><th style="${th}text-align:right;">Balance Due</th></tr></thead><tbody>${rows || `<tr><td colspan="5" style="${td}text-align:center;">No Receivables</td></tr>`}</tbody></table>`;
    }
    if (key === 'cashflow') {
      const totalIn = d.cashSales + d.partialCash + d.loanCollectionsCash + d.loanCollectionsBank + d.otherIncome;
      const rows = Object.entries(d.expByCat).map(([c, v]) => `<tr><td style="${td}">${esc(c)}</td><td style="${td}text-align:center;">${v.count}</td><td style="${td}text-align:right;">${fmt(v.amount)}</td></tr>`).join('');
      return `<h3 style="font-size:12px;font-weight:800;margin:10px 0 6px;">CASH FLOW &amp; EXPENSE SCHEDULE</h3>
        <p style="font-size:11px;margin:0 0 8px;">Total Inflows: <b>${fmt(totalIn)}</b> | Total Outflows: <b>${fmt(d.totalCashOutflow)}</b> | <b>Net Cash Movement: ${fmt(totalIn - d.totalCashOutflow)}</b></p>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;"><thead><tr><th style="${th}text-align:left;">Expense Category</th><th style="${th}">Entries</th><th style="${th}text-align:right;">Amount</th></tr></thead><tbody>${rows || `<tr><td colspan="3" style="${td}text-align:center;">No Expenses</td></tr>`}</tbody></table>`;
    }
    if (key === 'tax_inv') {
      const rows = d.periodInvoices.map(i => `<tr><td style="${td}">${esc(i.invoiceNo)}</td><td style="${td}">${esc(i.docType)}</td><td style="${td}">${esc(i.clientName)}</td><td style="${td}text-align:right;">${fmt(i.taxAmount||0)}</td><td style="${td}text-align:right;font-weight:700;">${fmt(i.total)}</td><td style="${td}text-align:right;">${fmt(i.dueAmount||0)}</td></tr>`).join('');
      return `<h3 style="font-size:12px;font-weight:800;margin:10px 0 6px;">TAX / VAT &amp; FORMAL INVOICES SCHEDULE</h3>
        <p style="font-size:11px;margin:0 0 8px;">Invoices: <b>${d.invOnly.length}</b> | VAT/Tax Collected: <b>${fmt(d.invTaxTotal)}</b> | Total Invoiced: <b>${fmt(d.invGrandTotal)}</b> | Unpaid Due: <b>${fmt(d.invDueTotal)}</b></p>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;"><thead><tr><th style="${th}text-align:left;">Doc #</th><th style="${th}text-align:left;">Type</th><th style="${th}text-align:left;">Client</th><th style="${th}text-align:right;">Tax/VAT</th><th style="${th}text-align:right;">Total</th><th style="${th}text-align:right;">Due</th></tr></thead><tbody>${rows || `<tr><td colspan="6" style="${td}text-align:center;">No formal invoices</td></tr>`}</tbody></table>`;
    }
    if (key === 'loans') {
      const rows = d.loans.map(l => `<tr><td style="${td}">${esc(l.lender)}</td><td style="${td}">${esc(l.name)}</td><td style="${td}text-align:right;">${fmt(l.principal)}</td><td style="${td}text-align:right;">${fmt(l.totalPaid)}</td><td style="${td}text-align:right;font-weight:700;">${fmt(l.remainingBalance)}</td></tr>`).join('');
      return `<h3 style="font-size:12px;font-weight:800;margin:10px 0 6px;">BUSINESS LOANS &amp; LIABILITIES SCHEDULE</h3>
        <p style="font-size:11px;margin:0 0 8px;">Sanctioned: <b>${fmt(d.loanPrincipal)}</b> | Repaid: <b>${fmt(d.loanPaid)}</b> | <b>Remaining Net Liability: ${fmt(d.loanRemaining)}</b></p>
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;"><thead><tr><th style="${th}text-align:left;">Lender</th><th style="${th}text-align:left;">Facility</th><th style="${th}text-align:right;">Principal</th><th style="${th}text-align:right;">Repaid</th><th style="${th}text-align:right;">Balance</th></tr></thead><tbody>${rows || `<tr><td colspan="5" style="${td}text-align:center;">No loan liabilities</td></tr>`}</tbody></table>`;
    }
    // audit_exc
    const rows = d.periodLogs.map(l => `<tr><td style="${td}">${B().fmtDate(l.createdAt)}</td><td style="${td}">${esc(l.action)}</td><td style="${td}">${esc(l.targetRef)}</td><td style="${td}">${esc(l.details)}</td><td style="${td}">${esc(l.reason)}</td></tr>`).join('');
    return `<h3 style="font-size:12px;font-weight:800;margin:10px 0 6px;">AUDIT COMPLIANCE, EXCEPTIONS &amp; MANAGER SECURITY LOG</h3>
      <p style="font-size:11px;margin:0 0 8px;">Voided Bills: <b>${d.voidedBills.length}</b> | Revised Bills: <b>${d.revisedBills.length}</b> | High-Discount Bills (≥10%): <b>${d.highDiscBills.length}</b> | Security Events: <b>${d.periodLogs.length}</b></p>
      <table style="width:100%;border-collapse:collapse;margin-bottom:14px;"><thead><tr><th style="${th}text-align:left;">Date</th><th style="${th}text-align:left;">Action</th><th style="${th}text-align:left;">Target</th><th style="${th}text-align:left;">Details</th><th style="${th}text-align:left;">Reason</th></tr></thead><tbody>${rows || `<tr><td colspan="5" style="${td}text-align:center;">Zero exceptions recorded</td></tr>`}</tbody></table>`;
  }

  // ==================== CSV GENERATOR FOR EVERY REPORT ====================
  function csvCell(v) { return `"${String(v ?? '').replace(/"/g, '""')}"`; }

  function exportCSVForKey(key, d) {
    let rows = [];
    if (key === 'zreport') {
      rows = [
        ['DAILY Z-REPORT & CASH CLOSURE', d.shop.shopName || 'Aurex POS', `${d.fromStr} to ${d.toStr}`],
        ['Opening Float', zFloat], ['Gross Sales', d.grossSales.toFixed(2)], ['Discounts', d.totalDiscounts.toFixed(2)],
        ['Net Sales', d.netSales.toFixed(2)], ['Cash Sales', d.cashSales.toFixed(2)], ['Partial Cash', d.partialCash.toFixed(2)],
        ['Credit Given', d.creditCreated.toFixed(2)], ['Cash Loan Collections', d.loanCollectionsCash.toFixed(2)],
        ['Other Income', d.otherIncome.toFixed(2)], ['Total Cash Outflows', d.totalCashOutflow.toFixed(2)],
        ['Expected Cash in Drawer', d.expectedDrawerCash.toFixed(2)],
        [], ['STAFF / CASHIER', 'BILLS', 'NET SALES', 'PAID', 'CREDIT'],
        ...Object.entries(d.byCashier).map(([n, c]) => [csvCell(n), c.count, c.sales.toFixed(2), c.paid.toFixed(2), c.due.toFixed(2)])
      ];
    } else if (key === 'pnl') {
      rows = [
        ['INCOME STATEMENT (P&L)', d.shop.shopName || 'Aurex POS', `${d.fromStr} to ${d.toStr}`],
        ['LINE ITEM', 'AMOUNT (Rs.)'],
        ['Gross Sales', d.grossSales.toFixed(2)], ['Less: Discounts', (-d.totalDiscounts).toFixed(2)],
        ['Net Sales', d.netSales.toFixed(2)], ['Less: COGS', (-d.totalCOGS).toFixed(2)],
        ['Gross Profit', d.grossProfit.toFixed(2)], ['Add: Other Income', d.otherIncome.toFixed(2)],
        ...Object.entries(d.opExpByCat).map(([c, v]) => [csvCell('Expense: ' + c), (-v.amount).toFixed(2)]),
        ['Total Operating Expenses', (-d.operatingExpenses).toFixed(2)],
        ['NET OPERATING PROFIT', d.netProfit.toFixed(2)]
      ];
    } else if (key === 'sales_reg') {
      rows = [
        ['DATE', 'BILL NO', 'CUSTOMER', 'CASHIER', 'PAYMENT MODE', 'STATUS', 'REVISED', 'GROSS', 'DISCOUNT', 'NET TOTAL', 'COGS', 'PROFIT', 'PAID', 'DUE'],
        ...d.allBills.map(b => [
          csvCell(B().fmtDate(b.createdAt)), b.billNo, csvCell(b.customerName||'Walk-in'), csvCell(b.createdByName||b.createdByUser||'Counter'),
          b.paymentMode||'Cash', b.status||'Paid', b.isRevised?'YES':'NO',
          Number(b.subtotal??b.total??0).toFixed(2), Number(b.discount||0).toFixed(2), Number(b.total||0).toFixed(2),
          Number(b.totalCost||0).toFixed(2), (Number(b.total||0)-Number(b.totalCost||0)).toFixed(2),
          Number(b.paidAmount??b.total??0).toFixed(2), Number(b.dueAmount||0).toFixed(2)
        ])
      ];
    } else if (key === 'prod_sales') {
      rows = [
        ['PRODUCT', 'SKU', 'CATEGORY', 'QTY SOLD', 'REVENUE (Rs.)', 'COGS (Rs.)', 'PROFIT (Rs.)', 'MARGIN %'],
        ...d.prodRows.map(r => [csvCell(r.name), csvCell(r.sku), csvCell(r.category), r.qty, r.rev.toFixed(2), r.cost.toFixed(2), r.profit.toFixed(2), r.marginPct.toFixed(1)])
      ];
    } else if (key === 'stock_val') {
      rows = [
        ['PRODUCT', 'SKU', 'CATEGORY', 'STOCK QTY', 'UNIT COST', 'TOTAL COST VALUE', 'UNIT SELL', 'TOTAL RETAIL VALUE', 'LOW ALERT'],
        ...d.products.map(p => [csvCell(p.name), csvCell(p.sku||''), csvCell(p.category||'General'), p.stock||0, Number(p.costPrice||0).toFixed(2), (Number(p.costPrice||0)*Number(p.stock||0)).toFixed(2), Number(p.sellingPrice||0).toFixed(2), (Number(p.sellingPrice||0)*Number(p.stock||0)).toFixed(2), p.lowStockAlert||5])
      ];
    } else if (key === 'ar_aging') {
      rows = [
        ['CUSTOMER', 'PHONE', 'AGE (DAYS)', 'AGING BUCKET', 'TOTAL PURCHASES', 'TOTAL PAID', 'OUTSTANDING BALANCE'],
        ...d.debtors.map(c => [csvCell(c.name), csvCell(c.phone||''), c.ageDays, c.bucket, Number(c.totalPurchases||0).toFixed(2), Number(c.totalPaid||0).toFixed(2), c.bal.toFixed(2)])
      ];
    } else if (key === 'cashflow') {
      rows = [
        ['EXPENSE CATEGORY', 'ENTRIES', 'TOTAL AMOUNT (Rs.)'],
        ...Object.entries(d.expByCat).map(([c, v]) => [csvCell(c), v.count, v.amount.toFixed(2)])
      ];
    } else if (key === 'tax_inv') {
      rows = [
        ['DOC NO', 'TYPE', 'ISSUE DATE', 'DUE DATE', 'CLIENT', 'STATUS', 'SUBTOTAL', 'DISCOUNT', 'TAX/VAT', 'GRAND TOTAL', 'PAID', 'DUE'],
        ...d.periodInvoices.map(i => [i.invoiceNo, i.docType, i.issueDate, i.dueDate, csvCell(i.clientName), i.status, Number(i.subtotal||0).toFixed(2), Number(i.discount||0).toFixed(2), Number(i.taxAmount||0).toFixed(2), Number(i.total||0).toFixed(2), Number(i.paidAmount||0).toFixed(2), Number(i.dueAmount||0).toFixed(2)])
      ];
    } else if (key === 'loans') {
      rows = [
        ['LENDER', 'FACILITY', 'ACCOUNT NO', 'FREQUENCY', 'PRINCIPAL', 'TOTAL INTEREST', 'REPAID', 'REMAINING BALANCE', 'NEXT DUE'],
        ...d.loans.map(l => [csvCell(l.lender), csvCell(l.name), csvCell(l.accountNo||''), l.frequency, Number(l.principal||0).toFixed(2), Number(l.totalInterest||0).toFixed(2), Number(l.totalPaid||0).toFixed(2), Number(l.remainingBalance||0).toFixed(2), l.nextDueDate||''])
      ];
    } else {
      rows = [
        ['DATE', 'ACTION', 'TARGET', 'DETAILS', 'REASON'],
        ...d.periodLogs.map(l => [csvCell(B().fmtDate(l.createdAt)), l.action, csvCell(l.targetRef), csvCell(l.details), csvCell(l.reason)])
      ];
    }

    const blob = new Blob([rows.map(r => r.join(',')).join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Aurex_${key}_${d.fromStr}_to_${d.toStr}.csv`;
    a.click();
    B().showToast(`${key.toUpperCase()} Excel/CSV downloaded!`);
  }

  // ==================== PUBLIC API ====================
  const api = {
    init() {
      try { injectReportsUI(); } catch (e) { console.warn('AurexReports init:', e); }
    },

    setMode(mode) {
      activeMode = mode;
      const isHub = mode === 'hub';
      document.getElementById('arpt-overview-pane')?.classList.toggle('hidden', isHub);
      document.getElementById('arpt-hub-pane')?.classList.toggle('hidden', !isHub);
      const bOv = document.getElementById('armode-overview');
      const bHub = document.getElementById('armode-hub');
      if (bOv) bOv.className = !isHub ? 'flex-1 py-2 rounded-xl text-xs font-extrabold bg-gold text-obsidian transition flex items-center justify-center gap-1.5' : 'flex-1 py-2 rounded-xl text-xs font-extrabold text-gray-300 hover:text-white transition flex items-center justify-center gap-1.5';
      if (bHub) bHub.className = isHub ? 'flex-1 py-2 rounded-xl text-xs font-extrabold bg-gold text-obsidian transition flex items-center justify-center gap-1.5' : 'flex-1 py-2 rounded-xl text-xs font-extrabold text-gray-300 hover:text-white transition flex items-center justify-center gap-1.5';
      if (isHub) renderActiveReportScreen();
    },

    setPeriod(p) {
      rptPeriod = p;
      const now = new Date();
      let from = todayISO(), to = todayISO();
      if (p === 'yesterday') {
        const y = new Date(now.getTime() - 86400000);
        from = to = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
      } else if (p === 'week') {
        const w = new Date(now.getTime() - 6 * 86400000);
        from = `${w.getFullYear()}-${String(w.getMonth() + 1).padStart(2, '0')}-${String(w.getDate()).padStart(2, '0')}`;
      } else if (p === 'month') {
        from = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      } else if (p === 'last_month') {
        const d1 = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const d2 = new Date(now.getFullYear(), now.getMonth(), 0);
        from = `${d1.getFullYear()}-${String(d1.getMonth() + 1).padStart(2, '0')}-01`;
        to = `${d2.getFullYear()}-${String(d2.getMonth() + 1).padStart(2, '0')}-${String(d2.getDate()).padStart(2, '0')}`;
      } else if (p === 'fy') {
        const fyStart = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
        from = `${fyStart}-04-01`;
        to = `${fyStart + 1}-03-31`;
      } else if (p === 'all') {
        from = '2020-01-01';
      }
      if (document.getElementById('arpt-from')) document.getElementById('arpt-from').value = from;
      if (document.getElementById('arpt-to')) document.getElementById('arpt-to').value = to;

      ['today', 'yesterday', 'week', 'month', 'last_month', 'fy', 'all'].forEach(k => {
        const b = document.getElementById('arp-' + k);
        if (!b) return;
        b.className = k === p
          ? 'px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-gold text-obsidian shrink-0'
          : 'px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-obsidian border border-borderDark text-gray-300 shrink-0';
      });
      renderActiveReportScreen();
    },

    onCustomDate() {
      rptPeriod = 'custom';
      ['today', 'yesterday', 'week', 'month', 'last_month', 'fy', 'all'].forEach(k => {
        const b = document.getElementById('arp-' + k);
        if (b) b.className = 'px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-obsidian border border-borderDark text-gray-300 shrink-0';
      });
      renderActiveReportScreen();
    },

    selectReport(key) {
      activeReportKey = key;
      renderCardsGrid();
      renderActiveReportScreen();
    },

    setZCash(kind, val) {
      if (kind === 'float') zFloat = Math.max(0, Number(val || 0));
      else zCounted = val;
      renderActiveReportScreen();
    },

    printActiveReport() {
      if (!B().checkDemoExportAllowed('Audit Report A4 PDF')) return;
      const d = computeAuditDataset();
      const meta = REPORT_LIST.find(x => x.key === activeReportKey) || REPORT_LIST[0];
      const box = document.getElementById('print-report-container');
      if (!box) return;
      box.innerHTML = `<div style="max-width:780px;margin:0 auto;">${a4Header(meta.title, d)}${buildSingleReportA4(activeReportKey, d)}${a4Footer()}</div>`;
      window.print();
    },

    exportActiveCSV() {
      if (!B().checkDemoExportAllowed('Audit Report CSV Export')) return;
      exportCSVForKey(activeReportKey, computeAuditDataset());
    },

    printCompleteAuditPack() {
      if (!B().checkDemoExportAllowed('Complete A4 Audit Pack PDF')) return;
      const d = computeAuditDataset();
      const box = document.getElementById('print-report-container');
      if (!box) return;
      const sections = ['pnl', 'cashflow', 'stock_val', 'ar_aging', 'loans', 'tax_inv', 'audit_exc']
        .map(k => `<div style="margin-bottom:18px;page-break-inside:avoid;">${buildSingleReportA4(k, d)}</div>`).join('');
      box.innerHTML = `<div style="max-width:780px;margin:0 auto;">${a4Header('COMPLETE FINANCIAL & AUDIT COMPLIANCE DOSSIER', d)}${sections}${a4Footer()}</div>`;
      window.print();
    }
  };

  window.AurexReports = api;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(() => api.init(), 130));
  } else {
    setTimeout(() => api.init(), 130);
  }
})();
