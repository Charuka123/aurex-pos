/* ============================================================================
   AUREX POS v4.0 — PRO A4 INVOICE & QUOTATION ENGINE (Modular Safe Plugin)
   Zero-risk additive module: works via window.AurexBridge with full try/catch.
   Cloud-synced to workspaces/{workspaceId}/invoices + LocalStorage fallback.
   ============================================================================ */
(function () {
  'use strict';

  const B = () => window.AurexBridge;
  let activeBillsSubTab = 'pos'; // 'pos' | 'invoices'
  let invFilter = 'all';
  let invDraft = null;
  let activeInvId = null;

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function todayStr() {
    const d = new Date();
    const off = d.getTimezoneOffset() * 60000;
    return new Date(d.getTime() - off).toISOString().slice(0, 10);
  }

  function addDaysStr(days) {
    const d = new Date(Date.now() + days * 86400000);
    const off = d.getTimezoneOffset() * 60000;
    return new Date(d.getTime() - off).toISOString().slice(0, 10);
  }

  function getInvoices() {
    const st = B()?.getState();
    if (!st) return [];
    if (!Array.isArray(st.invoices)) st.invoices = [];
    return st.invoices;
  }

  function injectInvoiceUI() {
    const tabBills = document.getElementById('tab-bills');
    if (!tabBills || document.getElementById('bills-mode-switcher')) return;

    // 1. Insert clean mode switcher at top of tab-bills (POS Bills | A4 Invoices & Quotes)
    const switcher = document.createElement('div');
    switcher.id = 'bills-mode-switcher';
    switcher.className = 'flex items-center gap-2 bg-card border border-borderDark rounded-2xl p-1.5';
    switcher.innerHTML = `
      <button type="button" id="bmode-pos" onclick="AurexInvoices.setSubTab('pos')"
        class="flex-1 py-2 rounded-xl text-xs font-extrabold bg-gold text-obsidian transition flex items-center justify-center gap-1.5">
        <i class="fa-solid fa-receipt"></i> POS Bills
      </button>
      <button type="button" id="bmode-invoices" onclick="AurexInvoices.setSubTab('invoices')"
        class="flex-1 py-2 rounded-xl text-xs font-extrabold text-gray-300 hover:text-white transition flex items-center justify-center gap-1.5" data-feature="invoices">
        <i class="fa-solid fa-file-invoice-dollar text-gold"></i> Invoices &amp; Quotes
        <span id="inv-count-pill" class="px-1.5 py-0.5 rounded-md bg-gold/20 text-goldBright text-[10px]">0</span>
      </button>
    `;

    // Wrap existing POS bills controls into #pos-bills-pane
    const posPane = document.createElement('div');
    posPane.id = 'pos-bills-pane';
    posPane.className = 'space-y-3';
    while (tabBills.firstChild) {
      posPane.appendChild(tabBills.firstChild);
    }

    // Create Invoices & Quotations pane
    const invPane = document.createElement('div');
    invPane.id = 'invoices-pane';
    invPane.className = 'hidden space-y-3';
    invPane.setAttribute('data-feature', 'invoices');
    invPane.innerHTML = `
      <div class="grid grid-cols-3 gap-2">
        <div class="bg-card border border-borderDark rounded-xl p-2.5 text-center">
          <p class="text-[10px] text-gray-400 font-medium">Total Docs</p>
          <p id="inv-kpi-count" class="text-sm font-extrabold text-white mt-0.5">0</p>
        </div>
        <div class="bg-card border border-borderDark rounded-xl p-2.5 text-center">
          <p class="text-[10px] text-gray-400 font-medium">Invoiced</p>
          <p id="inv-kpi-total" class="text-xs font-extrabold text-goldBright mt-1 truncate">Rs. 0</p>
        </div>
        <div class="bg-card border border-borderDark rounded-xl p-2.5 text-center">
          <p class="text-[10px] text-gray-400 font-medium">Unpaid Due</p>
          <p id="inv-kpi-due" class="text-xs font-extrabold text-crimsonAcc mt-1 truncate">Rs. 0</p>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <div class="relative flex-1">
          <i class="fa-solid fa-magnifying-glass absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs"></i>
          <input id="inv-search" type="text" placeholder="Search INV #, Quote #, Client..." oninput="AurexInvoices.renderList()"
            class="w-full bg-card border border-borderDark rounded-xl pl-9 pr-3 py-2.5 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-gold" />
        </div>
        <button type="button" onclick="AurexInvoices.openBuilder()" class="px-3.5 py-2.5 rounded-xl gold-gradient text-obsidian font-extrabold text-xs flex items-center gap-1.5 shadow-md active:scale-95 transition shrink-0">
          <i class="fa-solid fa-plus"></i> New Invoice
        </button>
      </div>

      <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
        <button type="button" id="invf-all" onclick="AurexInvoices.setFilter('all')" class="px-3 py-1.5 rounded-full text-xs font-semibold bg-gold text-obsidian shrink-0">All</button>
        <button type="button" id="invf-Invoice" onclick="AurexInvoices.setFilter('Invoice')" class="px-3 py-1.5 rounded-full text-xs font-semibold bg-card border border-borderDark text-gray-300 shrink-0">Invoices</button>
        <button type="button" id="invf-Quotation" onclick="AurexInvoices.setFilter('Quotation')" class="px-3 py-1.5 rounded-full text-xs font-semibold bg-card border border-borderDark text-gray-300 shrink-0">Quotations</button>
        <button type="button" id="invf-Unpaid" onclick="AurexInvoices.setFilter('Unpaid')" class="px-3 py-1.5 rounded-full text-xs font-semibold bg-card border border-borderDark text-gray-300 shrink-0">Unpaid / Partial</button>
        <button type="button" id="invf-Paid" onclick="AurexInvoices.setFilter('Paid')" class="px-3 py-1.5 rounded-full text-xs font-semibold bg-card border border-borderDark text-gray-300 shrink-0">Paid</button>
      </div>

      <div id="invoices-list" class="space-y-2.5"></div>
    `;

    tabBills.appendChild(switcher);
    tabBills.appendChild(posPane);
    tabBills.appendChild(invPane);

    // 2. Append Modals to document.body
    const modalsWrap = document.createElement('div');
    modalsWrap.id = 'aurex-invoice-modals';
    modalsWrap.innerHTML = `
      <!-- INVOICE / QUOTATION BUILDER MODAL -->
      <div id="modal-invoice-builder" class="modal-backdrop fixed inset-0 z-[58] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center">
        <div class="bg-card border-t sm:border border-borderDark rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden">
          <div class="p-4 border-b border-borderDark flex items-center justify-between">
            <h3 id="invb-title" class="text-sm font-extrabold text-white flex items-center gap-2">
              <i class="fa-solid fa-file-invoice-dollar text-gold"></i> Create Formal Invoice / Quote
            </h3>
            <button type="button" onclick="AurexInvoices.closeBuilder()" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>

          <div class="p-4 overflow-y-auto space-y-3.5 text-xs">
            <!-- Doc Type, Number & Status -->
            <div class="grid grid-cols-3 gap-2">
              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Document Type</label>
                <select id="invb-type" onchange="AurexInvoices.onTypeChange()" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-goldBright focus:outline-none focus:border-gold">
                  <option value="Invoice">Invoice</option>
                  <option value="Tax Invoice">Tax Invoice</option>
                  <option value="Proforma">Proforma</option>
                  <option value="Quotation">Quotation</option>
                </select>
              </div>
              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Doc Number</label>
                <input id="invb-no" type="text" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs font-mono font-bold text-white focus:outline-none focus:border-gold" />
              </div>
              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Status</label>
                <select id="invb-status" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-white focus:outline-none focus:border-gold">
                  <option value="Unpaid">Unpaid</option>
                  <option value="Partial">Partial</option>
                  <option value="Paid">Paid</option>
                  <option value="Draft">Draft</option>
                  <option value="Sent">Sent</option>
                </select>
              </div>
            </div>

            <!-- Dates -->
            <div class="grid grid-cols-2 gap-2">
              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Issue Date</label>
                <input id="invb-date" type="date" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white focus:outline-none focus:border-gold" />
              </div>
              <div>
                <label id="invb-due-lbl" class="text-[10px] text-gray-400 block mb-1">Due Date / Valid Until</label>
                <input id="invb-due-date" type="date" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white focus:outline-none focus:border-gold" />
              </div>
            </div>

            <!-- Client Details -->
            <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10px] font-bold uppercase tracking-wider text-gold">Bill To (Client / Company)</span>
                <select id="invb-cust-pick" onchange="AurexInvoices.pickCustomer(this.value)" class="bg-card border border-borderDark rounded-lg px-2 py-1 text-[10px] text-gray-200 max-w-[180px]">
                  <option value="">-- Select Saved Client --</option>
                </select>
              </div>
              <input id="invb-client-name" type="text" placeholder="Client or Company Name *" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-gold" />
              <div class="grid grid-cols-2 gap-2">
                <input id="invb-client-phone" type="tel" placeholder="Phone / WhatsApp" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-gold" />
                <input id="invb-client-tax" type="text" placeholder="VAT / Tax ID (Optional)" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-gold" />
              </div>
              <input id="invb-client-addr" type="text" placeholder="Client Address (Optional)" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-gold" />
            </div>

            <!-- Line Items -->
            <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-bold uppercase tracking-wider text-gold">Line Items</span>
                <button type="button" onclick="AurexInvoices.addCustomLine()" class="px-2.5 py-1 rounded-lg bg-gold/15 border border-gold/40 text-goldBright text-[10.5px] font-bold">
                  <i class="fa-solid fa-plus mr-0.5"></i> Custom Row
                </button>
              </div>

              <!-- Quick Add from Stock -->
              <div class="flex gap-1.5">
                <select id="invb-stock-pick" class="flex-1 bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white focus:outline-none focus:border-gold">
                  <option value="">+ Add item from Shop Stock...</option>
                </select>
                <button type="button" onclick="AurexInvoices.addStockLine()" class="px-3 py-2 rounded-xl bg-emeraldAcc/20 border border-emeraldAcc/40 text-emeraldAcc font-bold text-xs shrink-0">Add</button>
              </div>

              <div id="invb-items-list" class="space-y-2"></div>
            </div>

            <!-- Financials: Discount, Tax, Shipping, Advance -->
            <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Discount</label>
                  <div class="flex gap-1">
                    <select id="invb-disc-type" onchange="AurexInvoices.recalc()" class="bg-card border border-borderDark rounded-lg px-2 py-1.5 text-[11px] text-goldBright font-bold">
                      <option value="rs">Rs.</option>
                      <option value="pct">%</option>
                    </select>
                    <input id="invb-disc-val" type="number" min="0" step="0.01" value="0" oninput="AurexInvoices.recalc()" class="w-full bg-card border border-borderDark rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-gold" />
                  </div>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Tax / VAT (%)</label>
                  <input id="invb-tax-pct" type="number" min="0" max="100" step="0.1" value="0" oninput="AurexInvoices.recalc()" class="w-full bg-card border border-borderDark rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-gold" />
                </div>
              </div>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Delivery / Extra Fee (Rs.)</label>
                  <input id="invb-shipping" type="number" min="0" step="1" value="0" oninput="AurexInvoices.recalc()" class="w-full bg-card border border-borderDark rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-gold" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Advance / Paid (Rs.)</label>
                  <input id="invb-paid" type="number" min="0" step="1" value="0" oninput="AurexInvoices.recalc()" class="w-full bg-card border border-borderDark rounded-lg px-2.5 py-1.5 text-xs font-bold text-emeraldAcc focus:outline-none focus:border-gold" />
                </div>
              </div>

              <div class="border-t border-borderDark pt-2 space-y-1 text-xs">
                <div class="flex justify-between text-gray-400"><span>Subtotal</span><span id="invb-sub">Rs. 0.00</span></div>
                <div class="flex justify-between text-gray-400"><span>Discount</span><span id="invb-disc-amt">- Rs. 0.00</span></div>
                <div class="flex justify-between text-gray-400"><span>Tax / VAT</span><span id="invb-tax-amt">Rs. 0.00</span></div>
                <div class="flex justify-between text-sm font-extrabold text-goldBright pt-1 border-t border-borderDark">
                  <span>GRAND TOTAL</span><span id="invb-total">Rs. 0.00</span>
                </div>
                <div class="flex justify-between text-xs font-bold text-crimsonAcc">
                  <span>Balance Due</span><span id="invb-due">Rs. 0.00</span>
                </div>
              </div>
            </div>

            <!-- Bank Details & Terms -->
            <div class="space-y-2">
              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Payment / Bank Details (Auto-saved for future invoices)</label>
                <textarea id="invb-bank" rows="2" placeholder="e.g. Commercial Bank - Acc: 8001234567 (Your Shop Name)" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-gold"></textarea>
              </div>
              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Terms &amp; Notes</label>
                <textarea id="invb-notes" rows="2" placeholder="e.g. Payment due within 7 days. Goods once sold are subject to warranty terms." class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-gold"></textarea>
              </div>
            </div>
          </div>

          <div class="p-3.5 border-t border-borderDark flex gap-2">
            <button id="invb-del-btn" type="button" onclick="AurexInvoices.deleteEditing()" class="hidden px-3.5 py-2.5 rounded-xl bg-crimsonAcc/15 border border-crimsonAcc/30 text-crimsonAcc font-bold text-xs">Delete</button>
            <button type="button" onclick="AurexInvoices.saveDraft()" class="flex-1 py-3 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shadow-lg active:scale-95 transition">
              <i class="fa-solid fa-floppy-disk mr-1"></i> Save &amp; Preview A4
            </button>
          </div>
        </div>
      </div>

      <!-- INVOICE PREVIEW & ACTIONS MODAL -->
      <div id="modal-invoice-view" class="modal-backdrop fixed inset-0 z-[59] hidden bg-black/85 backdrop-blur-sm flex items-center justify-center p-3">
        <div class="bg-card border border-borderDark rounded-3xl w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden">
          <div class="p-3.5 border-b border-borderDark flex items-center justify-between gap-2">
            <h3 id="invv-header" class="text-sm font-extrabold text-white flex items-center gap-2 truncate">
              <i class="fa-solid fa-file-invoice text-gold"></i> Invoice Preview
            </h3>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" onclick="AurexInvoices.editActive()" class="px-2.5 py-1.5 rounded-lg bg-gold/15 border border-gold/40 text-goldBright text-[11px] font-bold">
                <i class="fa-solid fa-pen mr-1"></i> Edit
              </button>
              <button type="button" onclick="AurexInvoices.closeView()" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center">
                <i class="fa-solid fa-xmark"></i>
              </button>
            </div>
          </div>

          <!-- Convert Strip -->
          <div id="invv-convert-bar" class="px-3.5 py-2 bg-obsidian/80 border-b border-borderDark flex items-center justify-between gap-2 flex-wrap">
            <span id="invv-status-badge" class="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-gold/20 text-goldBright">UNPAID</span>
            <div class="flex items-center gap-1.5">
              <button id="invv-btn-to-inv" type="button" onclick="AurexInvoices.convertQuoteToInvoice()" class="hidden px-2.5 py-1 rounded-lg bg-blue-500/15 border border-blue-500/40 text-blue-400 text-[10.5px] font-bold">
                <i class="fa-solid fa-arrow-right-arrow-left mr-1"></i> Convert to Invoice
              </button>
              <button id="invv-btn-to-bill" type="button" onclick="AurexInvoices.convertToPOSBill()" class="px-2.5 py-1 rounded-lg bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc text-[10.5px] font-bold">
                <i class="fa-solid fa-cash-register mr-1"></i> Post to POS Bill
              </button>
            </div>
          </div>

          <!-- Scrollable Sheet Preview -->
          <div class="p-3 overflow-y-auto flex-1 bg-obsidian/60">
            <div id="invv-capture-sheet" class="bg-white text-slate-900 rounded-lg p-5 shadow-xl text-xs leading-relaxed"></div>
          </div>

          <!-- Action Buttons -->
          <div class="p-3 border-t border-borderDark grid grid-cols-3 gap-2">
            <button type="button" onclick="AurexInvoices.printActiveA4()" class="py-2.5 px-2 rounded-xl gold-gradient text-obsidian font-extrabold text-[11px] flex flex-col items-center justify-center gap-1 active:scale-95 transition">
              <i class="fa-solid fa-print text-sm"></i> Print / A4 PDF
            </button>
            <button type="button" onclick="AurexInvoices.downloadPNG()" class="py-2.5 px-2 rounded-xl bg-blue-500/15 border border-blue-500/40 text-blue-400 font-bold text-[11px] flex flex-col items-center justify-center gap-1 active:scale-95 transition">
              <i class="fa-solid fa-image text-sm"></i> Save PNG
            </button>
            <button type="button" onclick="AurexInvoices.shareWhatsApp()" class="py-2.5 px-2 rounded-xl bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-bold text-[11px] flex flex-col items-center justify-center gap-1 active:scale-95 transition" data-feature="whatsappShare">
              <i class="fa-brands fa-whatsapp text-sm"></i> WhatsApp
            </button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modalsWrap);
  }

  function renderA4HTML(inv) {
    const st = B().getState();
    const s = st.settings || {};
    const fmt = B().fmtRs;
    const shopName = esc(s.shopName || 'Aurex POS');
    const shopAddr = esc(s.shopAddress || '');
    const shopPhone = esc(s.shopPhone || '');
    const docLabel = String(inv.docType || 'INVOICE').toUpperCase();
    const rows = (inv.items || []).map((it, idx) => `
      <tr style="border-bottom:1px solid #e2e8f0;">
        <td style="padding:7px 6px;color:#475569;">${idx + 1}</td>
        <td style="padding:7px 6px;font-weight:600;color:#0f172a;">${esc(it.name)}${it.sku ? `<div style="font-size:10px;color:#64748b;font-weight:400;">SKU: ${esc(it.sku)}</div>` : ''}</td>
        <td style="padding:7px 6px;text-align:center;">${Number(it.qty || 1)}</td>
        <td style="padding:7px 6px;text-align:right;">${fmt(it.unitPrice)}</td>
        <td style="padding:7px 6px;text-align:right;font-weight:700;">${fmt(Number(it.qty || 1) * Number(it.unitPrice || 0))}</td>
      </tr>
    `).join('');

    const statusColor = inv.status === 'Paid' ? '#059669' : inv.status === 'Partial' ? '#d97706' : inv.status === 'Converted' ? '#2563eb' : '#dc2626';

    return `
      <div style="font-family:Inter,Arial,sans-serif;color:#0f172a;background:#fff;">
        <!-- Header Banner -->
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;border-bottom:3px solid #d4af37;padding-bottom:12px;margin-bottom:14px;">
          <div>
            <div style="font-size:18px;font-weight:900;letter-spacing:-0.3px;color:#0b0e14;">${shopName}</div>
            ${shopAddr ? `<div style="font-size:11px;color:#475569;margin-top:2px;">${shopAddr}</div>` : ''}
            ${shopPhone ? `<div style="font-size:11px;color:#475569;">Tel: ${shopPhone}</div>` : ''}
          </div>
          <div style="text-align:right;">
            <div style="font-size:17px;font-weight:900;color:#b8860b;letter-spacing:0.8px;">${esc(docLabel)}</div>
            <div style="font-family:monospace;font-size:12px;font-weight:700;color:#0f172a;margin-top:2px;">#${esc(inv.invoiceNo)}</div>
            <div style="display:inline-block;margin-top:4px;padding:2px 8px;border-radius:99px;font-size:10px;font-weight:800;color:#fff;background:${statusColor};">${esc(inv.status || 'Unpaid').toUpperCase()}</div>
          </div>
        </div>

        <!-- Bill To & Meta -->
        <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;">
          <div style="flex:1;">
            <div style="font-size:9px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:0.6px;">Bill To</div>
            <div style="font-size:13px;font-weight:800;color:#0f172a;margin-top:2px;">${esc(inv.clientName || 'Valued Client')}</div>
            ${inv.clientAddress ? `<div style="font-size:11px;color:#475569;">${esc(inv.clientAddress)}</div>` : ''}
            ${inv.clientPhone ? `<div style="font-size:11px;color:#475569;">Tel: ${esc(inv.clientPhone)}</div>` : ''}
            ${inv.clientTaxId ? `<div style="font-size:10px;color:#475569;">VAT/Tax ID: ${esc(inv.clientTaxId)}</div>` : ''}
          </div>
          <div style="text-align:right;font-size:11px;">
            <div><span style="color:#64748b;">Issue Date:</span> <b>${esc(inv.issueDate || todayStr())}</b></div>
            ${inv.dueDate ? `<div style="margin-top:2px;"><span style="color:#64748b;">${inv.docType === 'Quotation' ? 'Valid Until' : 'Due Date'}:</span> <b>${esc(inv.dueDate)}</b></div>` : ''}
            ${inv.linkedBillNo ? `<div style="margin-top:2px;color:#059669;font-weight:700;">POS Ref: ${esc(inv.linkedBillNo)}</div>` : ''}
          </div>
        </div>

        <!-- Items Table -->
        <table style="width:100%;border-collapse:collapse;font-size:11px;margin-bottom:14px;">
          <thead>
            <tr style="background:#0b0e14;color:#f5b942;">
              <th style="padding:7px 6px;text-align:left;width:28px;">#</th>
              <th style="padding:7px 6px;text-align:left;">Description</th>
              <th style="padding:7px 6px;text-align:center;width:48px;">Qty</th>
              <th style="padding:7px 6px;text-align:right;width:85px;">Unit Price</th>
              <th style="padding:7px 6px;text-align:right;width:95px;">Amount</th>
            </tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="5" style="padding:12px;text-align:center;color:#94a3b8;">No items</td></tr>'}</tbody>
        </table>

        <!-- Totals Box -->
        <div style="display:flex;justify-content:flex-end;margin-bottom:14px;">
          <div style="width:240px;font-size:11px;">
            <div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569;"><span>Subtotal</span><span>${fmt(inv.subtotal)}</span></div>
            ${Number(inv.discount || 0) > 0 ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569;"><span>Discount</span><span>- ${fmt(inv.discount)}</span></div>` : ''}
            ${Number(inv.taxAmount || 0) > 0 ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569;"><span>Tax / VAT (${Number(inv.taxPct || 0)}%)</span><span>${fmt(inv.taxAmount)}</span></div>` : ''}
            ${Number(inv.shipping || 0) > 0 ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569;"><span>Delivery / Extra</span><span>${fmt(inv.shipping)}</span></div>` : ''}
            <div style="display:flex;justify-content:space-between;padding:7px 8px;margin-top:4px;background:#0b0e14;color:#f5b942;border-radius:6px;font-size:13px;font-weight:900;">
              <span>GRAND TOTAL</span><span>${fmt(inv.total)}</span>
            </div>
            ${Number(inv.paidAmount || 0) > 0 ? `<div style="display:flex;justify-content:space-between;padding:4px 2px;color:#059669;font-weight:700;"><span>Paid / Advance</span><span>${fmt(inv.paidAmount)}</span></div>` : ''}
            ${Number(inv.dueAmount || 0) > 0 ? `<div style="display:flex;justify-content:space-between;padding:4px 2px;color:#dc2626;font-weight:800;"><span>BALANCE DUE</span><span>${fmt(inv.dueAmount)}</span></div>` : ''}
          </div>
        </div>

        <!-- Bank & Notes -->
        ${(inv.bankDetails || inv.notes) ? `
          <div style="border-top:1px solid #e2e8f0;padding-top:10px;display:grid;grid-template-columns:1fr 1fr;gap:12px;font-size:10.5px;color:#334155;">
            ${inv.bankDetails ? `<div><div style="font-weight:800;color:#0f172a;margin-bottom:2px;">Payment / Bank Details</div><div style="white-space:pre-line;">${esc(inv.bankDetails)}</div></div>` : '<div></div>'}
            ${inv.notes ? `<div><div style="font-weight:800;color:#0f172a;margin-bottom:2px;">Terms &amp; Notes</div><div style="white-space:pre-line;">${esc(inv.notes)}</div></div>` : '<div></div>'}
          </div>
        ` : ''}

        <!-- Signature Footer -->
        <div style="margin-top:22px;padding-top:10px;border-top:1px dashed #cbd5e1;display:flex;justify-content:space-between;align-items:flex-end;font-size:10px;color:#64748b;">
          <div>
            <div>${esc(s.receiptFooter || 'Thank you for your business!')}</div>
            <div style="font-size:9px;color:#94a3b8;margin-top:2px;">Generated via Aurex POS Enterprise</div>
          </div>
          <div style="text-align:center;min-width:130px;">
            <div style="border-bottom:1px solid #64748b;height:20px;margin-bottom:3px;"></div>
            <div style="font-weight:700;color:#0f172a;">Authorized Signature</div>
          </div>
        </div>
      </div>
    `;
  }

  function nextDocNumber(docType) {
    const list = getInvoices();
    const isQ = docType === 'Quotation';
    const prefix = isQ ? 'QT' : 'INV';
    const nums = list
      .map(x => String(x.invoiceNo || ''))
      .filter(n => n.startsWith(prefix + '-'))
      .map(n => parseInt(n.replace(/\D/g, ''), 10))
      .filter(n => !isNaN(n));
    const next = nums.length ? Math.max(...nums) + 1 : 1001;
    return `${prefix}-${next}`;
  }

  function renderDraftItems() {
    const el = document.getElementById('invb-items-list');
    if (!el || !invDraft) return;
    if (!invDraft.items.length) {
      el.innerHTML = `<div class="text-center py-4 text-[11px] text-gray-500">Add items from Stock or click "+ Custom Row"</div>`;
      recalc();
      return;
    }
    el.innerHTML = invDraft.items.map((it, i) => `
      <div class="bg-card border border-borderDark rounded-xl p-2.5 space-y-1.5">
        <div class="flex items-center gap-1.5">
          <input type="text" value="${esc(it.name)}" placeholder="Item / Service description"
            onchange="AurexInvoices.updateLine(${i}, 'name', this.value)"
            class="flex-1 bg-obsidian border border-borderDark rounded-lg px-2 py-1.5 text-xs font-semibold text-white focus:outline-none focus:border-gold" />
          <button type="button" onclick="AurexInvoices.removeLine(${i})" class="w-7 h-7 rounded-lg bg-crimsonAcc/15 text-crimsonAcc text-xs shrink-0">
            <i class="fa-solid fa-trash-can"></i>
          </button>
        </div>
        <div class="grid grid-cols-3 gap-1.5 items-center">
          <div>
            <span class="text-[9px] text-gray-400">Qty</span>
            <input type="number" min="0.01" step="1" value="${it.qty}" onchange="AurexInvoices.updateLine(${i}, 'qty', this.value)"
              class="w-full bg-obsidian border border-borderDark rounded-lg px-2 py-1 text-xs text-white text-center" />
          </div>
          <div>
            <span class="text-[9px] text-gray-400">Unit Price (Rs.)</span>
            <input type="number" min="0" step="0.5" value="${it.unitPrice}" onchange="AurexInvoices.updateLine(${i}, 'unitPrice', this.value)"
              class="w-full bg-obsidian border border-borderDark rounded-lg px-2 py-1 text-xs text-goldBright font-bold text-right" />
          </div>
          <div class="text-right pt-3">
            <span class="text-xs font-extrabold text-white">${B().fmtRs(Number(it.qty || 0) * Number(it.unitPrice || 0))}</span>
          </div>
        </div>
      </div>
    `).join('');
    recalc();
  }

  function recalc() {
    if (!invDraft) return { subtotal: 0, discount: 0, taxPct: 0, taxAmount: 0, shipping: 0, total: 0, paidAmount: 0, dueAmount: 0 };
    const subtotal = invDraft.items.reduce((s, it) => s + (Number(it.qty || 0) * Number(it.unitPrice || 0)), 0);
    const dType = document.getElementById('invb-disc-type')?.value || 'rs';
    const dVal = Math.max(0, Number(document.getElementById('invb-disc-val')?.value || 0));
    const discount = Math.min(subtotal, dType === 'pct' ? (subtotal * dVal / 100) : dVal);
    const afterDisc = Math.max(0, subtotal - discount);
    const taxPct = Math.max(0, Number(document.getElementById('invb-tax-pct')?.value || 0));
    const taxAmount = afterDisc * (taxPct / 100);
    const shipping = Math.max(0, Number(document.getElementById('invb-shipping')?.value || 0));
    const total = afterDisc + taxAmount + shipping;
    const paidAmount = Math.max(0, Number(document.getElementById('invb-paid')?.value || 0));
    const dueAmount = Math.max(0, total - paidAmount);

    const fmt = B().fmtRs;
    const setT = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    setT('invb-sub', fmt(subtotal));
    setT('invb-disc-amt', '- ' + fmt(discount));
    setT('invb-tax-amt', fmt(taxAmount));
    setT('invb-total', fmt(total));
    setT('invb-due', fmt(dueAmount));

    return { subtotal, discount, dType, dVal, taxPct, taxAmount, shipping, total, paidAmount, dueAmount };
  }

  const api = {
    init() {
      try {
        injectInvoiceUI();
        api.renderList();
      } catch (e) {
        console.warn('AurexInvoices init note:', e);
      }
    },

    setSubTab(tab) {
      if (tab === 'invoices' && !B().isFeatureEnabled('invoices')) {
        B().showToast('Invoices module is disabled for this plan.', 'error');
        return;
      }
      activeBillsSubTab = tab;
      const posBtn = document.getElementById('bmode-pos');
      const invBtn = document.getElementById('bmode-invoices');
      const posPane = document.getElementById('pos-bills-pane');
      const invPane = document.getElementById('invoices-pane');
      if (!posPane || !invPane) return;

      if (tab === 'invoices') {
        posPane.classList.add('hidden');
        invPane.classList.remove('hidden');
        if (posBtn) posBtn.className = 'flex-1 py-2 rounded-xl text-xs font-extrabold text-gray-300 hover:text-white transition flex items-center justify-center gap-1.5';
        if (invBtn) invBtn.className = 'flex-1 py-2 rounded-xl text-xs font-extrabold bg-gold text-obsidian transition flex items-center justify-center gap-1.5';
        api.renderList();
      } else {
        invPane.classList.add('hidden');
        posPane.classList.remove('hidden');
        if (posBtn) posBtn.className = 'flex-1 py-2 rounded-xl text-xs font-extrabold bg-gold text-obsidian transition flex items-center justify-center gap-1.5';
        if (invBtn) invBtn.className = 'flex-1 py-2 rounded-xl text-xs font-extrabold text-gray-300 hover:text-white transition flex items-center justify-center gap-1.5';
      }
    },

    setFilter(f) {
      invFilter = f;
      ['all', 'Invoice', 'Quotation', 'Unpaid', 'Paid'].forEach(k => {
        const el = document.getElementById('invf-' + k);
        if (el) {
          el.className = k === f
            ? 'px-3 py-1.5 rounded-full text-xs font-semibold bg-gold text-obsidian shrink-0'
            : 'px-3 py-1.5 rounded-full text-xs font-semibold bg-card border border-borderDark text-gray-300 shrink-0';
        }
      });
      api.renderList();
    },

    renderList() {
      const list = getInvoices();
      const pill = document.getElementById('inv-count-pill');
      if (pill) pill.textContent = String(list.length);

      const container = document.getElementById('invoices-list');
      if (!container) return;

      const totalVal = list.filter(x => x.docType !== 'Quotation').reduce((s, x) => s + Number(x.total || 0), 0);
      const totalDue = list.filter(x => x.docType !== 'Quotation' && x.status !== 'Paid').reduce((s, x) => s + Number(x.dueAmount || 0), 0);
      const setT = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
      setT('inv-kpi-count', String(list.length));
      setT('inv-kpi-total', B().fmtRs(totalVal));
      setT('inv-kpi-due', B().fmtRs(totalDue));

      const q = (document.getElementById('inv-search')?.value || '').toLowerCase();
      const filtered = list.filter(x => {
        const matchQ = (x.invoiceNo || '').toLowerCase().includes(q) || (x.clientName || '').toLowerCase().includes(q) || (x.docType || '').toLowerCase().includes(q);
        if (!matchQ) return false;
        if (invFilter === 'Invoice') return x.docType !== 'Quotation';
        if (invFilter === 'Quotation') return x.docType === 'Quotation';
        if (invFilter === 'Unpaid') return x.status === 'Unpaid' || x.status === 'Partial';
        if (invFilter === 'Paid') return x.status === 'Paid';
        return true;
      });

      if (!filtered.length) {
        container.innerHTML = `
          <div class="bg-card border border-borderDark rounded-2xl p-8 text-center space-y-2">
            <i class="fa-solid fa-file-invoice-dollar text-3xl text-gold/50"></i>
            <p class="text-xs font-bold text-gray-300">No invoices or quotations yet</p>
            <p class="text-[11px] text-gray-500">Create professional A4 PDF invoices &amp; quotes for corporate clients.</p>
          </div>`;
        return;
      }

      container.innerHTML = filtered.map(inv => {
        const isQ = inv.docType === 'Quotation';
        const stColor = inv.status === 'Paid' ? 'bg-emeraldAcc/15 text-emeraldAcc'
          : inv.status === 'Partial' ? 'bg-amberAcc/15 text-amberAcc'
          : inv.status === 'Converted' ? 'bg-blue-500/15 text-blue-400'
          : 'bg-crimsonAcc/15 text-crimsonAcc';
        return `
          <div onclick="AurexInvoices.openView('${esc(inv.id)}')" class="bg-card border border-borderDark hover:border-gold/50 rounded-2xl p-3.5 cursor-pointer active:scale-[0.99] transition">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="font-mono text-xs font-extrabold text-goldBright">${esc(inv.invoiceNo)}</span>
                  <span class="text-[9.5px] font-bold px-2 py-0.5 rounded-full ${isQ ? 'bg-blue-500/15 text-blue-400' : 'bg-gold/15 text-gold'}">${esc(inv.docType || 'Invoice')}</span>
                  <span class="text-[9.5px] font-bold px-2 py-0.5 rounded-full ${stColor}">${esc(inv.status || 'Unpaid')}</span>
                </div>
                <h4 class="text-sm font-bold text-white mt-1 truncate">${esc(inv.clientName || 'Client')}</h4>
                <p class="text-[10.5px] text-gray-400 mt-0.5">${esc(inv.issueDate || '')}${inv.dueDate ? ' • Due: ' + esc(inv.dueDate) : ''} • ${(inv.items || []).length} items</p>
              </div>
              <div class="text-right shrink-0">
                <p class="text-sm font-extrabold text-white">${B().fmtRs(inv.total)}</p>
                ${Number(inv.dueAmount || 0) > 0 && inv.status !== 'Paid' ? `<p class="text-[10px] font-bold text-crimsonAcc mt-0.5">Due: ${B().fmtRs(inv.dueAmount)}</p>` : ''}
              </div>
            </div>
          </div>
        `;
      }).join('');
    },

    openBuilder(editId = null) {
      if (!B().isFeatureEnabled('invoices')) { B().showToast('Invoices feature is disabled.', 'error'); return; }
      const st = B().getState();
      const existing = editId ? getInvoices().find(x => x.id === editId) : null;

      invDraft = existing
        ? JSON.parse(JSON.stringify(existing))
        : {
            id: null,
            docType: 'Invoice',
            invoiceNo: nextDocNumber('Invoice'),
            status: 'Unpaid',
            issueDate: todayStr(),
            dueDate: addDaysStr(7),
            customerId: '',
            clientName: '',
            clientPhone: '',
            clientAddress: '',
            clientTaxId: '',
            items: [],
            dType: 'rs',
            dVal: 0,
            taxPct: 0,
            shipping: 0,
            paidAmount: 0,
            bankDetails: st.settings?.invoiceBankDetails || '',
            notes: st.settings?.invoiceNotes || 'Thank you for your business!'
          };

      document.getElementById('invb-title').innerHTML = existing
        ? `<i class="fa-solid fa-pen text-gold"></i> Edit ${esc(existing.invoiceNo)}`
        : `<i class="fa-solid fa-file-invoice-dollar text-gold"></i> Create Formal Invoice / Quote`;

      document.getElementById('invb-type').value = invDraft.docType || 'Invoice';
      document.getElementById('invb-no').value = invDraft.invoiceNo || nextDocNumber('Invoice');
      document.getElementById('invb-status').value = invDraft.status || 'Unpaid';
      document.getElementById('invb-date').value = invDraft.issueDate || todayStr();
      document.getElementById('invb-due-date').value = invDraft.dueDate || addDaysStr(7);
      document.getElementById('invb-client-name').value = invDraft.clientName || '';
      document.getElementById('invb-client-phone').value = invDraft.clientPhone || '';
      document.getElementById('invb-client-tax').value = invDraft.clientTaxId || '';
      document.getElementById('invb-client-addr').value = invDraft.clientAddress || '';
      document.getElementById('invb-disc-type').value = invDraft.dType || 'rs';
      document.getElementById('invb-disc-val').value = invDraft.dVal ?? 0;
      document.getElementById('invb-tax-pct').value = invDraft.taxPct ?? 0;
      document.getElementById('invb-shipping').value = invDraft.shipping ?? 0;
      document.getElementById('invb-paid').value = invDraft.paidAmount ?? 0;
      document.getElementById('invb-bank').value = invDraft.bankDetails || '';
      document.getElementById('invb-notes').value = invDraft.notes || '';
      document.getElementById('invb-del-btn').classList.toggle('hidden', !existing);

      // Populate Customers & Stock pickers
      const cPick = document.getElementById('invb-cust-pick');
      cPick.innerHTML = '<option value="">-- Select Saved Client --</option>' +
        (st.customers || []).map(c => `<option value="${esc(c.id)}">${esc(c.name)} ${c.phone ? '(' + esc(c.phone) + ')' : ''}</option>`).join('');
      if (invDraft.customerId) cPick.value = invDraft.customerId;

      const sPick = document.getElementById('invb-stock-pick');
      sPick.innerHTML = '<option value="">+ Add item from Shop Stock...</option>' +
        (st.products || []).map(p => `<option value="${esc(p.id)}">${esc(p.name)} — ${B().fmtRs(p.sellingPrice)} (Qty: ${p.stock || 0})</option>`).join('');

      renderDraftItems();
      B().openModal('modal-invoice-builder');
    },

    closeBuilder() {
      B().closeModal('modal-invoice-builder');
    },

    onTypeChange() {
      if (!invDraft || invDraft.id) return;
      const t = document.getElementById('invb-type').value;
      document.getElementById('invb-no').value = nextDocNumber(t);
      document.getElementById('invb-due-lbl').textContent = t === 'Quotation' ? 'Valid Until' : 'Due Date';
    },

    pickCustomer(cid) {
      if (!cid || !invDraft) return;
      const c = (B().getState().customers || []).find(x => x.id === cid);
      if (!c) return;
      invDraft.customerId = c.id;
      document.getElementById('invb-client-name').value = c.name || '';
      document.getElementById('invb-client-phone').value = c.phone || '';
      document.getElementById('invb-client-addr').value = c.address || c.note || '';
    },

    addStockLine() {
      if (!invDraft) return;
      const pid = document.getElementById('invb-stock-pick').value;
      if (!pid) return;
      const p = (B().getState().products || []).find(x => x.id === pid);
      if (!p) return;
      const ex = invDraft.items.find(i => i.productId === p.id);
      if (ex) {
        ex.qty = Number(ex.qty || 1) + 1;
      } else {
        invDraft.items.push({
          productId: p.id,
          sku: p.sku || '',
          name: p.name,
          qty: 1,
          costPrice: Number(p.costPrice || 0),
          unitPrice: Number(p.sellingPrice || 0)
        });
      }
      document.getElementById('invb-stock-pick').value = '';
      renderDraftItems();
    },

    addCustomLine() {
      if (!invDraft) return;
      invDraft.items.push({ productId: null, sku: '', name: '', qty: 1, costPrice: 0, unitPrice: 0 });
      renderDraftItems();
    },

    updateLine(idx, field, val) {
      if (!invDraft || !invDraft.items[idx]) return;
      if (field === 'name') invDraft.items[idx].name = String(val || '').trim();
      else invDraft.items[idx][field] = Math.max(0, Number(val || 0));
      renderDraftItems();
    },

    removeLine(idx) {
      if (!invDraft) return;
      invDraft.items.splice(idx, 1);
      renderDraftItems();
    },

    recalc,

    async saveDraft() {
      if (!invDraft) return;
      const clientName = document.getElementById('invb-client-name').value.trim();
      if (!clientName) { B().showToast('Enter client or company name', 'error'); return; }
      const cleanItems = invDraft.items.filter(i => i.name && Number(i.qty) > 0);
      if (!cleanItems.length) { B().showToast('Add at least one line item', 'error'); return; }

      const calc = recalc();
      const docType = document.getElementById('invb-type').value || 'Invoice';
      let status = document.getElementById('invb-status').value || 'Unpaid';
      if (calc.paidAmount >= calc.total && calc.total > 0 && docType !== 'Quotation') status = 'Paid';
      else if (calc.paidAmount > 0 && calc.paidAmount < calc.total && status === 'Unpaid') status = 'Partial';

      const bankDetails = document.getElementById('invb-bank').value.trim();
      const notes = document.getElementById('invb-notes').value.trim();

      const record = {
        docType,
        invoiceNo: document.getElementById('invb-no').value.trim() || nextDocNumber(docType),
        status,
        issueDate: document.getElementById('invb-date').value || todayStr(),
        dueDate: document.getElementById('invb-due-date').value || '',
        customerId: invDraft.customerId || '',
        clientName,
        clientPhone: document.getElementById('invb-client-phone').value.trim(),
        clientTaxId: document.getElementById('invb-client-tax').value.trim(),
        clientAddress: document.getElementById('invb-client-addr').value.trim(),
        items: cleanItems,
        subtotal: calc.subtotal,
        dType: calc.dType,
        dVal: calc.dVal,
        discount: calc.discount,
        taxPct: calc.taxPct,
        taxAmount: calc.taxAmount,
        shipping: calc.shipping,
        total: calc.total,
        paidAmount: calc.paidAmount,
        dueAmount: calc.dueAmount,
        bankDetails,
        notes,
        linkedBillNo: invDraft.linkedBillNo || '',
        createdAt: invDraft.createdAt || Date.now(),
        updatedAt: Date.now()
      };

      const savedId = await B().dbSave('invoices', record, invDraft.id || null);
      // Remember shop's default bank details for future invoices
      if (bankDetails && !B().isDemoMode()) {
        B().dbSave('settings', { invoiceBankDetails: bankDetails, invoiceNotes: notes }, 'shop_config');
      }
      B().closeModal('modal-invoice-builder');
      api.renderList();
      B().showToast(`${record.docType} ${record.invoiceNo} saved!`);
      api.openView(savedId);
    },

    async deleteEditing() {
      if (!invDraft || !invDraft.id) return;
      if (!confirm(`Delete ${invDraft.invoiceNo} permanently?`)) return;
      await B().dbDelete('invoices', invDraft.id);
      B().closeModal('modal-invoice-builder');
      api.renderList();
      B().showToast('Document deleted');
    },

    openView(invId) {
      const inv = getInvoices().find(x => x.id === invId);
      if (!inv) return;
      activeInvId = inv.id;
      document.getElementById('invv-header').innerHTML = `<i class="fa-solid fa-file-invoice text-gold"></i> ${esc(inv.invoiceNo)} — ${esc(inv.docType)}`;
      document.getElementById('invv-status-badge').textContent = (inv.status || 'Unpaid').toUpperCase();
      document.getElementById('invv-btn-to-inv').classList.toggle('hidden', inv.docType !== 'Quotation');
      document.getElementById('invv-btn-to-bill').classList.toggle('hidden', Boolean(inv.linkedBillNo));
      document.getElementById('invv-capture-sheet').innerHTML = renderA4HTML(inv);
      B().openModal('modal-invoice-view');
    },

    closeView() {
      B().closeModal('modal-invoice-view');
    },

    editActive() {
      if (!activeInvId) return;
      B().closeModal('modal-invoice-view');
      api.openBuilder(activeInvId);
    },

    async convertQuoteToInvoice() {
      const inv = getInvoices().find(x => x.id === activeInvId);
      if (!inv || inv.docType !== 'Quotation') return;
      const newNo = nextDocNumber('Invoice');
      const copy = {
        ...JSON.parse(JSON.stringify(inv)),
        docType: 'Invoice',
        invoiceNo: newNo,
        status: 'Unpaid',
        issueDate: todayStr(),
        dueDate: addDaysStr(7),
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      delete copy.id;
      const newId = await B().dbSave('invoices', copy);
      await B().dbSave('invoices', { status: 'Converted', updatedAt: Date.now() }, inv.id);
      B().showToast(`Converted to Invoice ${newNo}!`);
      api.openView(newId);
    },

    async convertToPOSBill() {
      const inv = getInvoices().find(x => x.id === activeInvId);
      if (!inv || inv.linkedBillNo) return;
      if (!confirm(`Convert ${inv.invoiceNo} into an official POS Bill? This will deduct matching stock and log payment/credit.`)) return;

      const st = B().getState();
      const nextNum = (st.settings.lastBillNum || 1000) + 1;
      const prefix = (st.settings.billPrefix || 'AX').toUpperCase();
      const billNo = `${prefix}-${nextNum}`;
      const now = Date.now();
      const items = (inv.items || []).map(it => ({
        id: it.productId || ('inv_item_' + Math.random().toString(36).slice(2, 6)),
        name: it.name,
        sku: it.sku || '',
        costPrice: Number(it.costPrice || 0),
        sellingPrice: Number(it.unitPrice || 0),
        qty: Number(it.qty || 1),
        isService: !it.productId
      }));
      const totalCost = items.reduce((s, i) => s + (i.costPrice * i.qty), 0);
      const paidAmount = Math.min(Number(inv.total || 0), Number(inv.paidAmount || 0));
      const dueAmount = Math.max(0, Number(inv.total || 0) - paidAmount);
      const status = dueAmount <= 0 ? 'Paid' : paidAmount > 0 ? 'Partial' : 'Unpaid';
      const paymentMode = dueAmount <= 0 ? 'Cash' : paidAmount > 0 ? 'Partial' : 'Credit';

      const billId = await B().dbSave('bills', {
        billNo,
        customerId: inv.customerId || null,
        customerName: inv.clientName || 'Client',
        customerPhone: inv.clientPhone || '',
        customRef: `From ${inv.invoiceNo}`,
        paymentMode,
        status,
        items,
        subtotal: Number(inv.subtotal || 0),
        discount: Number(inv.discount || 0),
        total: Number(inv.total || 0),
        totalCost,
        paidAmount,
        dueAmount,
        createdAt: now
      });

      await B().dbSave('settings', { lastBillNum: nextNum }, 'shop_config');

      for (const it of items) {
        if (it.isService) continue;
        const prod = (st.products || []).find(p => p.id === it.id);
        if (prod) {
          await B().dbSave('products', { stock: Math.max(0, Number(prod.stock || 0) - it.qty) }, prod.id);
        }
      }

      if (paidAmount > 0) {
        await B().dbSave('transactions', {
          type: 'sale',
          title: `Invoice Payment (${billNo})`,
          category: 'POS Sales',
          amount: paidAmount,
          note: `${inv.clientName} • ${inv.invoiceNo}`,
          billId,
          createdAt: now,
          auto: true
        });
      }

      if (inv.customerId) {
        const cust = (st.customers || []).find(c => c.id === inv.customerId);
        if (cust) {
          const newBal = Number(cust.balance || 0) + dueAmount;
          const ledger = Array.isArray(cust.ledger) ? [...cust.ledger] : [];
          ledger.push({ type: 'bill', billNo, billId, amount: inv.total, paid: paidAmount, due: dueAmount, runningBalance: newBal, note: `Invoice ${inv.invoiceNo} -> ${billNo}`, date: now });
          await B().dbSave('customers', {
            balance: newBal,
            totalPurchases: Number(cust.totalPurchases || 0) + Number(inv.total || 0),
            totalPaid: Number(cust.totalPaid || 0) + paidAmount,
            ledger,
            updatedAt: now
          }, cust.id);
        }
      }

      await B().dbSave('invoices', { linkedBillNo: billNo, status: status === 'Paid' ? 'Paid' : inv.status, updatedAt: now }, inv.id);
      B().showToast(`Posted to POS Bill ${billNo}!`);
      api.openView(inv.id);
    },

    printActiveA4() {
      if (!B().checkDemoExportAllowed('A4 Invoice Print / PDF')) return;
      const inv = getInvoices().find(x => x.id === activeInvId);
      if (!inv) return;
      const box = document.getElementById('print-report-container');
      if (!box) return;
      box.innerHTML = renderA4HTML(inv);
      window.print();
    },

    printBillAsA4(billId) {
      if (!B().checkDemoExportAllowed('A4 Invoice Print / PDF')) return;
      const st = B().getState();
      const b = (st.bills || []).find(x => x.id === (billId || st.activeReceiptBillId));
      if (!b) return;
      const tempInv = {
        docType: 'INVOICE',
        invoiceNo: b.billNo,
        status: b.status || 'Paid',
        issueDate: new Date(b.createdAt || Date.now()).toISOString().slice(0, 10),
        dueDate: '',
        clientName: b.customerName || 'Walk-in Customer',
        clientPhone: b.customerPhone || '',
        clientAddress: b.customRef ? `Ref: ${b.customRef}` : '',
        items: (b.items || []).map(i => ({ name: i.name, sku: i.sku || '', qty: i.qty, unitPrice: i.sellingPrice })),
        subtotal: b.subtotal,
        discount: b.discount,
        taxPct: 0,
        taxAmount: 0,
        shipping: 0,
        total: b.total,
        paidAmount: b.paidAmount ?? b.total,
        dueAmount: b.dueAmount || 0,
        bankDetails: st.settings?.invoiceBankDetails || '',
        notes: st.settings?.invoiceNotes || ''
      };
      const box = document.getElementById('print-report-container');
      if (!box) return;
      box.innerHTML = renderA4HTML(tempInv);
      window.print();
    },

    async downloadPNG() {
      if (!B().checkDemoExportAllowed('Invoice PNG Download')) return;
      const inv = getInvoices().find(x => x.id === activeInvId);
      const el = document.getElementById('invv-capture-sheet');
      if (!inv || !el || typeof html2canvas === 'undefined') return;
      try {
        B().showToast('Generating Invoice PNG...');
        const canvas = await html2canvas(el, { scale: 2, backgroundColor: '#ffffff' });
        const a = document.createElement('a');
        a.download = `${inv.invoiceNo}_${(inv.clientName || 'Client').replace(/\W+/g, '_')}.png`;
        a.href = canvas.toDataURL('image/png');
        a.click();
        B().showToast('Invoice PNG saved!');
      } catch (e) {
        B().showToast('PNG export failed', 'error');
      }
    },

    shareWhatsApp() {
      if (!B().checkDemoExportAllowed('WhatsApp Invoice Share')) return;
      const inv = getInvoices().find(x => x.id === activeInvId);
      if (!inv) return;
      const s = B().getState().settings || {};
      const fmt = B().fmtRs;
      const lines = [
        `*${s.shopName || 'Aurex POS'}*`,
        `${String(inv.docType || 'INVOICE').toUpperCase()} #*${inv.invoiceNo}*`,
        `Date: ${inv.issueDate}${inv.dueDate ? ` | Due: ${inv.dueDate}` : ''}`,
        `Client: ${inv.clientName}`,
        `--------------------------`,
        ...(inv.items || []).map(i => `• ${i.name} (${i.qty} x ${fmt(i.unitPrice)}) = ${fmt(i.qty * i.unitPrice)}`),
        `--------------------------`,
        inv.discount > 0 ? `Discount: -${fmt(inv.discount)}` : '',
        inv.taxAmount > 0 ? `Tax (${inv.taxPct}%): ${fmt(inv.taxAmount)}` : '',
        `*GRAND TOTAL: ${fmt(inv.total)}*`,
        inv.paidAmount > 0 ? `Paid: ${fmt(inv.paidAmount)}` : '',
        inv.dueAmount > 0 ? `*BALANCE DUE: ${fmt(inv.dueAmount)}*` : `Status: *${inv.status}*`,
        inv.bankDetails ? `\n*Payment Details:*\n${inv.bankDetails}` : '',
        `\n${s.receiptFooter || 'Thank you!'}`
      ].filter(Boolean).join('\n');

      const phone = inv.clientPhone ? B().formatPhoneForWA(inv.clientPhone) : '';
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(lines)}`, '_blank');
    }
  };

  window.AurexInvoices = api;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(() => api.init(), 80));
  } else {
    setTimeout(() => api.init(), 80);
  }
})();
