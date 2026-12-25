/* ============================================================================
   AUREX POS v4.0 — PERSONALIZED HYBRID GEMINI AI STUDIO + VOICE & BARCODE
   Zero-risk additive plugin using window.AurexBridge.
   Supports: Cloudflare Worker Proxy (Admin-managed) | Local BYOK | Offline AI
   ============================================================================ */
(function () {
  'use strict';

  const B = () => window.AurexBridge;
  const LS_AI_KEY = 'aurex_pos_local_gemini_key_v4';
  const LS_AI_PROFILE = 'aurex_pos_ai_profile_v4';

  let chatHistory = [];
  let scannedItems = [];
  let activeAiTab = 'chat';
  let barcodeStream = null;
  let barcodeScanTarget = 'pos'; // 'pos' | 'stock'

  const DEFAULT_PROFILE = {
    aiName: 'Aurex AI',
    ownerCallName: 'Boss',
    language: 'Singlish',
    tone: 'Friendly Business Partner',
    customPrompt: ''
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatMdLite(text) {
    return esc(text)
      .replace(/\*\*(.+?)\*\*/g, '<b class="text-goldBright">$1</b>')
      .replace(/\*(.+?)\*/g, '<i>$1</i>')
      .replace(/^###\s+(.+)$/gm, '<div class="font-extrabold text-gold mt-2 mb-1">$1</div>')
      .replace(/^[-•]\s+(.+)$/gm, '<div class="pl-2.5 flex gap-1.5"><span class="text-gold">•</span><span>$1</span></div>')
      .replace(/\n/g, '<br>');
  }

  function getProfile() {
    const st = B()?.getState();
    let local = {};
    try { local = JSON.parse(localStorage.getItem(LS_AI_PROFILE) || '{}'); } catch (e) {}
    return { ...DEFAULT_PROFILE, ...local, ...(st?.settings?.aiProfile || {}) };
  }

  function resolveWorkerUrl(raw) {
    const u = String(raw || '').trim();
    if (!u || u.includes('yourname') || u.includes('storeyournameworkersdev')) return 'https://aurex-pos.charukasithum999.workers.dev/api/ai';
    return u;
  }

  function buildCleanContents(history) {
    const clean = [];
    for (const m of history) {
      const txt = String(m?.text || '').trim();
      if (!txt) continue;
      const role = m.role === 'user' ? 'user' : 'model';
      if (clean.length === 0 && role !== 'user') continue; // Gemini REQUIRES first turn to be 'user'
      if (clean.length > 0 && clean[clean.length - 1].role === role) {
        clean[clean.length - 1].parts.push({ text: txt });
      } else {
        clean.push({ role, parts: [{ text: txt }] });
      }
    }
    return clean;
  }

  function normalizeAiModel(raw) {
    const m = String(raw || '').trim();
    if (!m || m === 'gemini-2.5-flash' || m === 'gemini-2.5-flash-lite' || m === 'gemini-2.0-flash' || m === 'gemini-1.5-flash') {
      return 'gemini-flash-latest';
    }
    return m;
  }

  function getAiConnectionMode() {
    const st = B()?.getState();
    const localKey = (localStorage.getItem(LS_AI_KEY) || '').trim();
    const workerUrl = resolveWorkerUrl(st?.sysConfig?.aiWorkerUrl);
    const model = normalizeAiModel(st?.sysConfig?.aiModel);
    // Prefer Aurex Cloud Worker (secure, centralized & auto-updated); fallback to personal key if needed
    if (workerUrl) return { mode: 'worker', workerUrl, model };
    if (localKey) return { mode: 'direct', apiKey: localKey, model };
    return { mode: 'offline', model };
  }

  // ==================== BUSINESS TELEMETRY ENGINE (READ-ONLY) ====================
  function computeShopAnalytics() {
    const st = B().getState();
    const now = Date.now();
    const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
    const t0 = startToday.getTime();
    const t7 = now - 7 * 86400000;
    const t30 = now - 30 * 86400000;

    const validBills = (st.bills || []).filter(b => b.status !== 'Voided');
    const sumBills = (arr) => arr.reduce((acc, b) => {
      acc.sales += Number(b.total || 0);
      acc.paid += Number(b.paidAmount ?? b.total ?? 0);
      acc.due += Number(b.dueAmount || 0);
      acc.cost += Number(b.totalCost || 0);
      acc.count += 1;
      return acc;
    }, { sales: 0, paid: 0, due: 0, cost: 0, count: 0 });

    const todayB = sumBills(validBills.filter(b => (b.createdAt || 0) >= t0));
    const weekB = sumBills(validBills.filter(b => (b.createdAt || 0) >= t7));
    const monthB = sumBills(validBills.filter(b => (b.createdAt || 0) >= t30));

    const expensesToday = (st.transactions || []).filter(t => t.type === 'expense' && (t.createdAt || 0) >= t0).reduce((s, t) => s + Number(t.amount || 0), 0);
    const expensesMonth = (st.transactions || []).filter(t => t.type === 'expense' && (t.createdAt || 0) >= t30).reduce((s, t) => s + Number(t.amount || 0), 0);

    // 30-day velocity per product
    const sold30 = {};
    const rev30 = {};
    validBills.filter(b => (b.createdAt || 0) >= t30).forEach(b => {
      (b.items || []).forEach(it => {
        const key = it.id || it.name;
        sold30[key] = (sold30[key] || 0) + Number(it.qty || 0);
        rev30[key] = (rev30[key] || 0) + (Number(it.sellingPrice || 0) * Number(it.qty || 0));
      });
    });

    const products = st.products || [];
    const lowStock = products.filter(p => Number(p.stock || 0) <= Number(p.lowStockAlert || 5));
    const forecast = products.map(p => {
      const q30 = sold30[p.id] || sold30[p.name] || 0;
      const dailyRate = q30 / 30;
      const curStock = Number(p.stock || 0);
      const daysLeft = dailyRate > 0 ? Math.floor(curStock / dailyRate) : (curStock <= Number(p.lowStockAlert || 5) ? 0 : 999);
      const marginPct = Number(p.sellingPrice || 0) > 0
        ? ((Number(p.sellingPrice) - Number(p.costPrice || 0)) / Number(p.sellingPrice)) * 100 : 0;
      const recOrder = dailyRate > 0 ? Math.max(5, Math.ceil(dailyRate * 14) - curStock) : Math.max(5, Number(p.lowStockAlert || 5) * 2 - curStock);
      return {
        id: p.id, name: p.name, sku: p.sku || '', category: p.category || 'General',
        stock: curStock, costPrice: Number(p.costPrice || 0), sellingPrice: Number(p.sellingPrice || 0),
        sold30: q30, rev30: rev30[p.id] || 0, dailyRate, daysLeft, marginPct, recOrder: Math.max(0, recOrder)
      };
    });

    const urgentRestock = forecast
      .filter(f => f.daysLeft <= 10 || f.stock <= 3)
      .sort((a, b) => a.daysLeft - b.daysLeft)
      .slice(0, 12);

    const deadStock = forecast
      .filter(f => f.stock > 0 && f.sold30 === 0)
      .sort((a, b) => (b.stock * b.costPrice) - (a.stock * a.costPrice))
      .slice(0, 10);

    const topSellers = [...forecast].filter(f => f.sold30 > 0).sort((a, b) => b.rev30 - a.rev30).slice(0, 8);
    const lowMargin = forecast.filter(f => f.costPrice > 0 && f.marginPct < 12).slice(0, 8);

    const debtors = (st.customers || []).filter(c => Number(c.balance || 0) > 0).sort((a, b) => (b.balance || 0) - (a.balance || 0));
    const totalCreditDue = debtors.reduce((s, c) => s + Number(c.balance || 0), 0);

    const activeLoans = (st.bizLoans || []).filter(l => Number(l.remainingBalance || 0) > 0);
    const totalLoanLiability = activeLoans.reduce((s, l) => s + Number(l.remainingBalance || 0), 0);

    const unpaidInvoices = (st.invoices || []).filter(i => i.docType !== 'Quotation' && i.status !== 'Paid');
    const unpaidInvTotal = unpaidInvoices.reduce((s, i) => s + Number(i.dueAmount || 0), 0);

    return {
      shopName: st.settings?.shopName || 'Aurex Shop',
      businessType: st.settings?.businessType || 'Retail',
      today: { ...todayB, expenses: expensesToday, grossProfit: todayB.sales - todayB.cost, netProfit: (todayB.sales - todayB.cost) - expensesToday },
      week: { ...weekB, grossProfit: weekB.sales - weekB.cost },
      month: { ...monthB, expenses: expensesMonth, grossProfit: monthB.sales - monthB.cost, netProfit: (monthB.sales - monthB.cost) - expensesMonth },
      productCount: products.length,
      stockCostValue: products.reduce((s, p) => s + Number(p.costPrice || 0) * Number(p.stock || 0), 0),
      lowStockCount: lowStock.length,
      urgentRestock,
      deadStock,
      topSellers,
      lowMargin,
      debtors: debtors.slice(0, 10),
      totalCreditDue,
      debtorCount: debtors.length,
      totalLoanLiability,
      activeLoanCount: activeLoans.length,
      unpaidInvoiceCount: unpaidInvoices.length,
      unpaidInvTotal
    };
  }

  function buildSystemInstruction() {
    const p = getProfile();
    const a = computeShopAnalytics();
    const fmt = B().fmtRs;

    const langRule = p.language === 'Sinhala' ? 'Always reply in natural, clear Sinhala (සිංහල).'
      : p.language === 'Singlish' ? 'Reply in friendly Sri Lankan Sinhala/Singlish mix (mostly Sinhala with natural English business terms like Profit, Stock, Margin, Credit).'
      : p.language === 'English' ? 'Always reply in clear, concise business English.'
      : p.language === 'Tamil' ? 'Always reply in natural Tamil.'
      : 'Match the exact language the user writes in (Sinhala, Singlish, Tamil, or English).';

    return [
      `You are "${p.aiName}", the personalized AI Business Advisor for "${a.shopName}" (${a.businessType}, Sri Lanka, Currency: LKR Rs.).`,
      `Address the shop owner as "${p.ownerCallName}". Tone: ${p.tone}.`,
      langRule,
      p.customPrompt ? `Owner's custom instructions & goals: ${p.customPrompt}` : '',
      `NEVER invent fake numbers. Use ONLY the live shop telemetry below. Keep answers practical, actionable, and concise with bullet points.`,
      `\n--- LIVE SHOP SNAPSHOT ---`,
      `Today: ${a.today.count} bills | Sales: ${fmt(a.today.sales)} | Gross Profit: ${fmt(a.today.grossProfit)} | Expenses: ${fmt(a.today.expenses)} | Net Profit: ${fmt(a.today.netProfit)}`,
      `Last 7 Days: ${a.week.count} bills | Sales: ${fmt(a.week.sales)} | Gross Profit: ${fmt(a.week.grossProfit)}`,
      `Last 30 Days: ${a.month.count} bills | Sales: ${fmt(a.month.sales)} | Expenses: ${fmt(a.month.expenses)} | Net Profit: ${fmt(a.month.netProfit)}`,
      `Inventory: ${a.productCount} products | Cost Value: ${fmt(a.stockCostValue)} | Low Stock: ${a.lowStockCount} items`,
      `Top Sellers (30d): ${a.topSellers.map(x => `${x.name} (qty:${x.sold30}, rev:${fmt(x.rev30)})`).join('; ') || 'None yet'}`,
      `Urgent Restock: ${a.urgentRestock.slice(0, 6).map(x => `${x.name} (left:${x.stock}, ~${x.daysLeft}d, rec:+${x.recOrder})`).join('; ') || 'All healthy'}`,
      `Dead Stock (0 sales 30d): ${a.deadStock.slice(0, 6).map(x => `${x.name} (qty:${x.stock})`).join('; ') || 'None'}`,
      `Customer Credit Due: ${fmt(a.totalCreditDue)} across ${a.debtorCount} clients. Top debtors: ${a.debtors.slice(0, 5).map(c => `${c.name}: ${fmt(c.balance)}`).join('; ') || 'None'}`,
      `Business Loans Remaining: ${fmt(a.totalLoanLiability)} (${a.activeLoanCount} active loans) | Unpaid Invoices: ${a.unpaidInvoiceCount} (${fmt(a.unpaidInvTotal)})`
    ].filter(Boolean).join('\n');
  }

  // Instant Offline / Local Fallback Brain (Works 100% offline with zero API needed)
  function localSmartAnswer(question) {
    const q = String(question || '').toLowerCase();
    const a = computeShopAnalytics();
    const p = getProfile();
    const fmt = B().fmtRs;
    const isEn = p.language === 'English';

    if (/profit|ලාභ|laaba|labha|today|අද|ada|sales|විකුණුම්/.test(q)) {
      return isEn
        ? `**${a.shopName} — Today & 30-Day Performance (${p.ownerCallName})**\n• Today's Sales: **${fmt(a.today.sales)}** (${a.today.count} bills)\n• Today's Expenses: **${fmt(a.today.expenses)}**\n• Today's Net Profit: **${fmt(a.today.netProfit)}**\n• 30-Day Sales: **${fmt(a.month.sales)}** | 30-Day Net Profit: **${fmt(a.month.netProfit)}**`
        : `**${a.shopName} — අද සහ මාසික වාර්තාව (${p.ownerCallName})**\n• අද මුළු විකුණුම්: **${fmt(a.today.sales)}** (බිල් ${a.today.count})\n• අද වියදම්: **${fmt(a.today.expenses)}**\n• අද ඇත්ත Net Profit: **${fmt(a.today.netProfit)}**\n• පහුගිය දින 30 විකුණුම්: **${fmt(a.month.sales)}** | Net Profit: **${fmt(a.month.netProfit)}**`;
    }
    if (/stock|ස්ටොක්|restock|low|අඩු|ඉවර|order|dead/.test(q)) {
      const urg = a.urgentRestock.slice(0, 5).map(x => `• **${x.name}** — ඉතිරි: ${x.stock} (ගෙනෙන්න: +${x.recOrder})`).join('\n') || '• දැනට අවසන් වීමට ආසන්න භාණ්ඩ නැත ✅';
      const dead = a.deadStock.slice(0, 4).map(x => `• ${x.name} (Stock: ${x.stock})`).join('\n') || '• නැත';
      return `**Stock Health Report (${a.productCount} Items | Value: ${fmt(a.stockCostValue)})**\n### ඉක්මනින් Order කළ යුතු භාණ්ඩ:\n${urg}\n### Dead Stock (දින 30ක් නොවිකුණුන):\n${dead}`;
    }
    if (/credit|loan|ණය|naya|debtor|customer|පාරිභෝගික/.test(q)) {
      const top = a.debtors.slice(0, 5).map(c => `• **${c.name}** (${c.phone || 'No phone'}): **${fmt(c.balance)}**`).join('\n') || '• ණය ශේෂ ඇති පාරිභෝගිකයන් නැත ✅';
      return `**ණය සහ ගෙවීම් සාරාංශය**\n• ලැබිය යුතු පාරිභෝගික ණය: **${fmt(a.totalCreditDue)}** (${a.debtorCount} දෙනෙක්)\n${top}\n• ව්‍යාපාරික බැංකු/ලීසිං ණය ඉතිරිය: **${fmt(a.totalLoanLiability)}** (${a.activeLoanCount} active)\n• නොගෙවූ Invoices: **${a.unpaidInvoiceCount}** (${fmt(a.unpaidInvTotal)})`;
    }
    if (/top|best|වැඩියෙන්|fast|selling/.test(q)) {
      const list = a.topSellers.slice(0, 6).map((x, i) => `• ${i + 1}. **${x.name}** — විකිණුනේ: ${x.sold30} | ආදායම: **${fmt(x.rev30)}**`).join('\n') || '• තවම විකුණුම් දත්ත ප්‍රමාණවත් නැත.';
      return `**වැඩියෙන්ම විකිණෙන භාණ්ඩ (පහුගිය දින 30)**\n${list}`;
    }

    return `**${p.aiName} — ${a.shopName} Live Snapshot (${p.ownerCallName})**\n• අද විකුණුම්: **${fmt(a.today.sales)}** | Net Profit: **${fmt(a.today.netProfit)}**\n• Low Stock: **${a.lowStockCount}** items | Customer Credit: **${fmt(a.totalCreditDue)}**\n• Business Loans: **${fmt(a.totalLoanLiability)}** | Unpaid Invoices: **${a.unpaidInvoiceCount}**\n\n💡 *Offline Local AI මගින් පිළිතුරු දෙන ලදී. සම්පූර්ණ Gemini AI බලය සඳහා Settings/Admin හරහා Gemini Cloud සම්බන්ධ කරන්න.*`;
  }

  async function callGemini({ contents, systemInstruction, generationConfig = null }) {
    const conn = getAiConnectionMode();
    if (conn.mode === 'offline' || !navigator.onLine) {
      return { ok: false, offline: true, error: 'Offline or Gemini proxy not configured' };
    }

    try {
      let res;
      if (conn.mode === 'worker') {
        const headers = { 'Content-Type': 'application/json' };
        try {
          const u = window.firebase?.auth?.()?.currentUser;
          if (u && typeof u.getIdToken === 'function') {
            const tok = await u.getIdToken();
            if (tok) headers['Authorization'] = 'Bearer ' + tok;
          }
        } catch (e) {}
        res = await fetch(conn.workerUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            shopId: B().getActiveShopId() || 'DEMO-SANDBOX',
            model: conn.model,
            contents,
            systemInstruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined,
            generationConfig: generationConfig || undefined
          })
        });
      } else {
        const directModels = [...new Set([conn.model, 'gemini-flash-latest', 'gemini-3.5-flash-lite'])];
        for (const dm of directModels) {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(dm)}:generateContent?key=${encodeURIComponent(conn.apiKey)}`;
          res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents,
              systemInstruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined,
              generationConfig: generationConfig || undefined
            })
          });
          if (res.ok || ![404, 429, 503].includes(res.status)) break;
        }
      }
      const data = await res.json();
      if (!res.ok) {
        return { ok: false, error: data?.error?.message || data?.error || `HTTP ${res.status}` };
      }
      const text = (data?.candidates?.[0]?.content?.parts || []).map(pt => pt.text || '').join('\n').trim();
      if (!text) return { ok: false, error: 'Empty AI response' };
      return { ok: true, text, mode: conn.mode, model: conn.model };
    } catch (err) {
      return { ok: false, error: err.message || 'Network error' };
    }
  }

  // ==================== UI INJECTION ====================
  function injectAIButtonsAndModal() {
    // 1. Header AI Sparkle Button (next to Settings)
    const headerRight = document.querySelector('#app-shell header > div:last-child');
    if (headerRight && !document.getElementById('header-ai-btn')) {
      const btn = document.createElement('button');
      btn.id = 'header-ai-btn';
      btn.type = 'button';
      btn.setAttribute('data-feature', 'ai');
      btn.onclick = () => api.openStudio('chat');
      btn.className = 'px-2.5 h-10 rounded-xl bg-gradient-to-r from-[#d4af37]/25 to-[#a855f7]/25 border border-gold/60 text-goldBright font-extrabold text-xs flex items-center gap-1.5 shadow-md active:scale-95 transition';
      btn.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles text-goldBright"></i><span>AI</span>`;
      headerRight.insertBefore(btn, headerRight.lastElementChild);
    }

    // 2. Voice Billing + Barcode Scan Buttons in POS Search Bar
    const posSearch = document.getElementById('pos-search');
    if (posSearch && !document.getElementById('pos-ai-tools-inline')) {
      posSearch.classList.remove('pr-4');
      posSearch.classList.add('pr-20');
      const wrap = document.createElement('div');
      wrap.id = 'pos-ai-tools-inline';
      wrap.className = 'absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1';
      wrap.innerHTML = `
        <button type="button" id="btn-pos-voice" onclick="AurexAI.startVoiceSearch()" title="Voice Billing Search"
          class="w-8 h-8 rounded-lg bg-obsidian border border-borderDark text-gold hover:border-gold flex items-center justify-center active:scale-95 transition" data-feature="ai">
          <i class="fa-solid fa-microphone text-xs"></i>
        </button>
        <button type="button" id="btn-pos-barcode" onclick="AurexAI.openBarcodeScanner('pos')" title="Scan Barcode"
          class="w-8 h-8 rounded-lg bg-obsidian border border-borderDark text-emeraldAcc hover:border-emeraldAcc flex items-center justify-center active:scale-95 transition">
          <i class="fa-solid fa-barcode text-xs"></i>
        </button>
      `;
      posSearch.parentElement.appendChild(wrap);

      // Hardware USB/Bluetooth Barcode Scanner instant Enter-to-Add-Cart
      posSearch.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        const val = posSearch.value.trim().toLowerCase();
        if (!val) return;
        const prods = B().getState().products || [];
        const exact = prods.find(p => (p.sku || '').trim().toLowerCase() === val || (p.name || '').trim().toLowerCase() === val);
        if (exact) {
          e.preventDefault();
          B().addToCart(exact.id);
          posSearch.value = '';
          if (typeof window.renderPOS === 'function') window.renderPOS();
          B().showToast(`Scanned: ${exact.name}`);
        }
      });
    }

    // 3. AI Bill Scanner Shortcut Button in Stock Tab
    const stockSearch = document.getElementById('stock-search');
    if (stockSearch && !document.getElementById('stock-ai-scan-btn')) {
      const bar = stockSearch.parentElement?.parentElement;
      if (bar) {
        const scanBtn = document.createElement('button');
        scanBtn.id = 'stock-ai-scan-btn';
        scanBtn.type = 'button';
        scanBtn.setAttribute('data-feature', 'ai');
        scanBtn.onclick = () => api.openStudio('scanner');
        scanBtn.className = 'px-3 py-2.5 rounded-xl bg-purple-500/20 border border-purple-400/50 text-purple-300 font-bold text-xs flex items-center gap-1.5 active:scale-95 transition shrink-0';
        scanBtn.innerHTML = `<i class="fa-solid fa-camera"></i> AI Scan`;
        bar.appendChild(scanBtn);
      }
    }

    // 4. Main Aurex AI Studio Modal + Barcode Modal
    if (document.getElementById('modal-aurex-ai')) return;
    const modalContainer = document.createElement('div');
    modalContainer.id = 'aurex-ai-modals';
    modalContainer.innerHTML = `
      <!-- AUREX AI STUDIO MODAL -->
      <div id="modal-aurex-ai" class="modal-backdrop fixed inset-0 z-[62] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center">
        <div class="bg-card border-t sm:border border-gold/40 rounded-t-3xl sm:rounded-3xl w-full max-w-lg h-[90vh] sm:h-[85vh] flex flex-col overflow-hidden shadow-2xl">
          <!-- Header -->
          <div class="p-3.5 border-b border-borderDark flex items-center justify-between gap-2 bg-gradient-to-r from-obsidian to-[#1a1524]">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-9 h-9 rounded-xl gold-gradient text-obsidian flex items-center justify-center font-black shadow shrink-0">
                <i class="fa-solid fa-wand-magic-sparkles"></i>
              </div>
              <div class="min-w-0">
                <h3 id="ai-studio-title" class="text-sm font-extrabold text-white truncate">Aurex AI Studio</h3>
                <p id="ai-studio-badge" class="text-[10px] text-goldBright font-semibold truncate">Hybrid Gemini Intelligence</p>
              </div>
            </div>
            <button type="button" onclick="AurexAI.closeStudio()" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center shrink-0">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>

          <!-- 5-Tab Bar -->
          <div class="px-2.5 py-2 bg-obsidian border-b border-borderDark flex items-center gap-1 overflow-x-auto no-scrollbar">
            <button type="button" id="aitab-chat" onclick="AurexAI.setTab('chat')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0"><i class="fa-solid fa-comments mr-1"></i>Analyst</button>
            <button type="button" id="aitab-scanner" onclick="AurexAI.setTab('scanner')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-camera mr-1"></i>Bill Scan</button>
            <button type="button" id="aitab-stock" onclick="AurexAI.setTab('stock')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-stethoscope mr-1"></i>Stock Doc</button>
            <button type="button" id="aitab-studio" onclick="AurexAI.setTab('studio')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-bullhorn mr-1"></i>Marketing</button>
            <button type="button" id="aitab-profile" onclick="AurexAI.setTab('profile')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-sliders mr-1"></i>Personalize</button>
          </div>

          <!-- TAB 1: AI ANALYST CHAT -->
          <div id="aipane-chat" class="flex-1 flex flex-col min-h-0">
            <div class="px-3 pt-2.5 pb-1.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              <button type="button" onclick="AurexAI.quickAsk('අද ඇත්ත ලාභය සහ මේ මාසයේ තත්ත්වය කොහොමද?')" class="px-2.5 py-1 rounded-full bg-obsidian border border-gold/30 text-[10.5px] font-semibold text-goldBright shrink-0">💰 අද ලාභය?</button>
              <button type="button" onclick="AurexAI.quickAsk('ඉක්මනින් ඉවර වෙන්න යන භාණ්ඩ සහ order කරන්න ඕන ප්‍රමාණ මොනාද?')" class="px-2.5 py-1 rounded-full bg-obsidian border border-borderDark text-[10.5px] font-semibold text-gray-300 shrink-0">📦 Low Stock Forecast</button>
              <button type="button" onclick="AurexAI.quickAsk('වැඩිම ණය තියෙන පාරිභෝගිකයන් කවුද?')" class="px-2.5 py-1 rounded-full bg-obsidian border border-borderDark text-[10.5px] font-semibold text-gray-300 shrink-0">👥 ණයකාරයෝ</button>
              <button type="button" onclick="AurexAI.quickAsk('මේ සතියේ ලාභය වැඩි කරගන්න මගේ කඩේට ගැළපෙන උපදෙස් 3ක් දෙන්න')" class="px-2.5 py-1 rounded-full bg-obsidian border border-borderDark text-[10.5px] font-semibold text-gray-300 shrink-0">🚀 Profit Tips</button>
            </div>
            <div id="ai-chat-messages" class="flex-1 overflow-y-auto p-3 space-y-2.5 text-xs"></div>
            <div class="p-2.5 border-t border-borderDark bg-obsidian flex items-center gap-2">
              <input id="ai-chat-input" type="text" placeholder="Ask anything (සිංහල / Singlish / English)..."
                onkeydown="if(event.key==='Enter') AurexAI.sendChat()"
                class="flex-1 bg-card border border-borderDark rounded-xl px-3 py-2.5 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-gold" />
              <button id="ai-chat-send-btn" type="button" onclick="AurexAI.sendChat()" class="px-3.5 py-2.5 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shrink-0 active:scale-95 transition">
                <i class="fa-solid fa-paper-plane"></i>
              </button>
            </div>
          </div>

          <!-- TAB 2: AI SUPPLIER BILL SCANNER (GEMINI VISION) -->
          <div id="aipane-scanner" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div class="bg-obsidian border border-gold/30 rounded-2xl p-3.5 space-y-2.5">
              <h4 class="font-extrabold text-goldBright flex items-center gap-1.5">
                <i class="fa-solid fa-camera-retro"></i> AI Supplier Bill Scanner (Photo → Stock)
              </h4>
              <p class="text-[11px] text-gray-400">
                Take a photo of your supplier bill (printed or handwritten). Gemini AI extracts every item, cost &amp; qty — you review and confirm before saving.
              </p>
              <label class="w-full py-3 rounded-xl gold-gradient text-obsidian font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer shadow active:scale-95 transition">
                <i class="fa-solid fa-cloud-arrow-up"></i> Capture / Upload Supplier Bill Photo
                <input id="ai-bill-file" type="file" accept="image/*" capture="environment" onchange="AurexAI.handleBillPhoto(event)" class="hidden" />
              </label>
              <div id="ai-scan-status" class="hidden text-[11px] text-goldBright font-semibold text-center py-1"></div>
            </div>

            <div id="ai-scan-results-wrap" class="hidden space-y-2.5">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-extrabold text-white">Extracted Items Preview (<span id="ai-scan-count">0</span>)</span>
                <label class="flex items-center gap-1.5 text-[10.5px] text-gray-300 cursor-pointer">
                  <input id="ai-scan-log-exp" type="checkbox" checked class="accent-gold" /> Log as Expense
                </label>
              </div>
              <div id="ai-scan-items-list" class="space-y-2"></div>
              <button type="button" onclick="AurexAI.commitScannedItems()" class="w-full py-3 rounded-xl bg-emeraldAcc text-obsidian font-extrabold text-xs shadow-lg active:scale-95 transition">
                <i class="fa-solid fa-check-double mr-1"></i> Confirm &amp; Save All to Shop Stock
              </button>
            </div>
          </div>

          <!-- TAB 3: STOCK DOCTOR & FORECASTER -->
          <div id="aipane-stock" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div class="flex items-center justify-between">
              <h4 class="font-extrabold text-white flex items-center gap-1.5"><i class="fa-solid fa-chart-line text-gold"></i> 30-Day Stock Velocity &amp; Forecast</h4>
              <button type="button" onclick="AurexAI.sendSupplierOrderWA()" class="px-2.5 py-1.5 rounded-lg bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-bold text-[10.5px]">
                <i class="fa-brands fa-whatsapp mr-1"></i> Order List WA
              </button>
            </div>
            <div id="ai-stock-doctor-body" class="space-y-3"></div>
          </div>

          <!-- TAB 4: WHATSAPP MARKETING & CREDIT STUDIO -->
          <div id="aipane-studio" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3.5 text-xs">
            <!-- Credit Reminder Generator -->
            <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
              <h4 class="font-extrabold text-goldBright"><i class="fa-solid fa-hand-holding-dollar mr-1"></i> Smart Credit Reminder Drafter</h4>
              <div class="grid grid-cols-2 gap-2">
                <select id="ai-cred-cust" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white"></select>
                <select id="ai-cred-tone" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-goldBright font-bold">
                  <option value="Polite & Friendly">Polite / සුහද</option>
                  <option value="Professional Firm">Firm / විධිමත්</option>
                  <option value="Urgent Final Notice">Urgent / හදිසි</option>
                </select>
              </div>
              <button type="button" onclick="AurexAI.draftCreditMessage()" class="w-full py-2.5 rounded-xl bg-gold/20 border border-gold/50 text-goldBright font-extrabold text-xs">
                <i class="fa-solid fa-wand-magic-sparkles mr-1"></i> Generate Personalized Reminder
              </button>
            </div>

            <!-- Promo Offer Generator -->
            <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
              <h4 class="font-extrabold text-emeraldAcc"><i class="fa-solid fa-bullhorn mr-1"></i> WhatsApp &amp; Facebook Promo Writer</h4>
              <div class="grid grid-cols-2 gap-2">
                <select id="ai-promo-goal" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white">
                  <option value="Clear Dead Stock with Discount">Dead Stock Clearance</option>
                  <option value="Weekend Flash Sale">Weekend Special Offer</option>
                  <option value="New Arrivals Announcement">New Stock Arrival</option>
                  <option value="Loyalty Thank You Offer">Regular Customer VIP Offer</option>
                </select>
                <input id="ai-promo-extra" type="text" placeholder="Offer e.g. 15% OFF" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
              </div>
              <button type="button" onclick="AurexAI.draftPromoPost()" class="w-full py-2.5 rounded-xl bg-emeraldAcc/20 border border-emeraldAcc/50 text-emeraldAcc font-extrabold text-xs">
                <i class="fa-solid fa-sparkles mr-1"></i> Write Promo Post
              </button>
            </div>

            <!-- Draft Output Box -->
            <div class="space-y-2">
              <label class="text-[10px] font-bold uppercase text-gray-400">Generated Message (Editable)</label>
              <textarea id="ai-studio-output" rows="5" placeholder="Your AI-generated WhatsApp/Facebook message will appear here..." class="w-full bg-obsidian border border-borderDark rounded-xl p-3 text-xs text-white focus:outline-none focus:border-gold"></textarea>
              <div class="grid grid-cols-2 gap-2">
                <button type="button" onclick="AurexAI.copyStudioOutput()" class="py-2.5 rounded-xl bg-card border border-borderDark text-gray-200 font-bold text-xs"><i class="fa-solid fa-copy mr-1"></i> Copy Text</button>
                <button type="button" onclick="AurexAI.sendStudioWhatsApp()" class="py-2.5 rounded-xl bg-emeraldAcc text-obsidian font-extrabold text-xs"><i class="fa-brands fa-whatsapp mr-1"></i> Open WhatsApp</button>
              </div>
            </div>
          </div>

          <!-- TAB 5: PERSONALIZE MY AI -->
          <div id="aipane-profile" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div class="bg-obsidian border border-gold/30 rounded-2xl p-3.5 space-y-3">
              <div>
                <h4 class="font-extrabold text-goldBright"><i class="fa-solid fa-user-astronaut mr-1"></i> Personalize Your Shop AI</h4>
                <p class="text-[10.5px] text-gray-400 mt-0.5">Customize how your AI talks, what language it uses, and your shop's business goals.</p>
              </div>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">AI Assistant Name</label>
                  <input id="aip-name" type="text" placeholder="Aurex AI" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-gold" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Call Me (Owner Name)</label>
                  <input id="aip-owner" type="text" placeholder="Boss / Sir / Lakmal" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-gold" />
                </div>
              </div>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Preferred Language</label>
                  <select id="aip-lang" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-goldBright">
                    <option value="Singlish">Sinhala + English (Singlish)</option>
                    <option value="Sinhala">Pure Sinhala (සිංහල)</option>
                    <option value="English">English</option>
                    <option value="Tamil">Tamil (தமிழ்)</option>
                    <option value="Auto">Auto Match</option>
                  </select>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">AI Personality / Tone</label>
                  <select id="aip-tone" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white">
                    <option value="Friendly Business Partner">Friendly Partner</option>
                    <option value="Strict Financial Auditor">Strict Financial Auditor</option>
                    <option value="Sales & Marketing Expert">Sales &amp; Marketing Coach</option>
                    <option value="Short & Direct Executive">Short &amp; Direct</option>
                  </select>
                </div>
              </div>
              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Custom Business Goals / Instructions</label>
                <textarea id="aip-custom" rows="3" placeholder="e.g. Focus on fast-moving items, remind me about credit recovery every Friday, keep profit margin above 20%." class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-gold"></textarea>
              </div>
              <button type="button" onclick="AurexAI.savePersonalization()" class="w-full py-2.5 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shadow">
                <i class="fa-solid fa-floppy-disk mr-1"></i> Save AI Personalization
              </button>
            </div>

            <!-- Optional Personal Device API Key (BYOK) -->
            <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-bold text-gray-200"><i class="fa-solid fa-key text-gold mr-1"></i> Cloud Engine Status</span>
                <span id="aip-conn-pill" class="text-[10px] font-bold px-2 py-0.5 rounded bg-gold/15 text-goldBright">Checking...</span>
              </div>
              <p class="text-[10px] text-gray-400">Managed automatically via Aurex Cloud. Optionally enter your own Google AI Studio Gemini key below (stored only on this phone):</p>
              <div class="flex gap-1.5">
                <input id="aip-local-key" type="password" placeholder="Optional personal Gemini API Key..." class="flex-1 bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white font-mono" />
                <button type="button" onclick="AurexAI.saveLocalKey()" class="px-3 py-2 rounded-xl bg-card border border-gold/40 text-goldBright font-bold text-xs shrink-0">Save</button>
              </div>
              <button type="button" id="aip-test-btn" onclick="AurexAI.testConnection()" class="w-full py-2 rounded-xl bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-extrabold text-xs">
                <i class="fa-solid fa-plug-circle-check mr-1"></i> Test Gemini AI Connection
              </button>
              <p id="aip-test-out" class="text-[10.5px] font-mono text-gray-400 hidden"></p>
            </div>
          </div>
        </div>
      </div>

      <!-- CAMERA BARCODE SCANNER MODAL -->
      <div id="modal-barcode-scan" class="modal-backdrop fixed inset-0 z-[66] hidden bg-black/90 backdrop-blur-sm flex items-center justify-center p-4">
        <div class="bg-card border border-gold/40 rounded-3xl w-full max-w-sm overflow-hidden">
          <div class="p-3.5 border-b border-borderDark flex items-center justify-between">
            <h3 class="text-sm font-extrabold text-white"><i class="fa-solid fa-barcode text-gold mr-1.5"></i> Barcode / QR Scanner</h3>
            <button type="button" onclick="AurexAI.closeBarcodeScanner()" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
          </div>
          <div class="p-3 space-y-3">
            <div class="relative rounded-2xl overflow-hidden bg-black aspect-[4/3] flex items-center justify-center">
              <video id="barcode-video" class="w-full h-full object-cover" playsinline muted></video>
              <div class="absolute inset-x-8 top-1/2 -translate-y-1/2 h-0.5 bg-crimsonAcc shadow-lg"></div>
            </div>
            <p id="barcode-status" class="text-[11px] text-center text-gray-300">Point camera at product barcode...</p>
            <div class="flex gap-1.5">
              <input id="barcode-manual-inp" type="text" placeholder="Or type/scan SKU here..." onkeydown="if(event.key==='Enter') AurexAI.applyScannedCode(this.value)" class="flex-1 bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white font-mono" />
              <button type="button" onclick="AurexAI.applyScannedCode(document.getElementById('barcode-manual-inp').value)" class="px-3 py-2 rounded-xl gold-gradient text-obsidian font-bold text-xs">Find</button>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modalContainer);
  }

  function renderChat() {
    const el = document.getElementById('ai-chat-messages');
    if (!el) return;
    const p = getProfile();
    if (!chatHistory.length) {
      const a = computeShopAnalytics();
      chatHistory.push({
        role: 'model',
        text: `ආයුබෝවන් **${p.ownerCallName}**! මම **${p.aiName}** — **${a.shopName}** හි ඔබේ පුද්ගලික AI සහායකයා. අද විකුණුම් **${B().fmtRs(a.today.sales)}** (${a.today.count} bills). මොනවාද දැනගන්න ඕනි?`
      });
    }
    el.innerHTML = chatHistory.map(m => {
      const isUser = m.role === 'user';
      return `
        <div class="flex ${isUser ? 'justify-end' : 'justify-start'}">
          <div class="${isUser ? 'bg-gold text-obsidian font-semibold rounded-2xl rounded-br-sm' : 'bg-obsidian border border-borderDark text-gray-100 rounded-2xl rounded-bl-sm'} px-3.5 py-2.5 max-w-[88%] leading-relaxed">
            ${isUser ? esc(m.text) : formatMdLite(m.text)}
          </div>
        </div>
      `;
    }).join('');
    el.scrollTop = el.scrollHeight;
  }

  function renderStockDoctor() {
    const body = document.getElementById('ai-stock-doctor-body');
    if (!body) return;
    const a = computeShopAnalytics();
    const fmt = B().fmtRs;

    const urgHtml = a.urgentRestock.length
      ? a.urgentRestock.map(x => `
        <div class="bg-obsidian border ${x.daysLeft <= 3 ? 'border-crimsonAcc/40' : 'border-amberAcc/30'} rounded-xl p-2.5 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="font-bold text-white truncate">${esc(x.name)}</p>
            <p class="text-[10px] text-gray-400">Stock: <b class="text-crimsonAcc">${x.stock}</b> • 30d Sold: ${x.sold30} • Est. Left: <b class="text-amberAcc">${x.daysLeft >= 999 ? 'Low' : x.daysLeft + 'd'}</b></p>
          </div>
          <span class="px-2 py-1 rounded-lg bg-gold/15 text-goldBright font-extrabold text-[10.5px] shrink-0">Order +${x.recOrder}</span>
        </div>`).join('')
      : `<div class="bg-obsidian border border-emeraldAcc/30 rounded-xl p-3 text-emeraldAcc text-center font-bold">All stock levels look healthy! ✅</div>`;

    const deadHtml = a.deadStock.length
      ? a.deadStock.map(x => `
        <div class="bg-obsidian border border-borderDark rounded-xl p-2.5 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="font-semibold text-gray-200 truncate">${esc(x.name)}</p>
            <p class="text-[10px] text-gray-500">0 sales in 30 days • Tied capital: ${fmt(x.stock * x.costPrice)}</p>
          </div>
          <span class="text-[10px] font-bold text-amberAcc shrink-0">Qty: ${x.stock}</span>
        </div>`).join('')
      : `<div class="text-[11px] text-gray-500 text-center py-2">No dead stock detected.</div>`;

    const marginHtml = a.lowMargin.length
      ? a.lowMargin.map(x => `
        <div class="bg-obsidian border border-borderDark rounded-xl p-2 flex items-center justify-between">
          <span class="truncate text-gray-200">${esc(x.name)}</span>
          <span class="text-[10px] font-extrabold text-crimsonAcc shrink-0">${x.marginPct.toFixed(1)}% margin</span>
        </div>`).join('')
      : '';

    body.innerHTML = `
      <div class="space-y-1.5">
        <p class="text-[10.5px] font-extrabold uppercase tracking-wider text-crimsonAcc">🔥 Urgent Restock Predictions</p>
        ${urgHtml}
      </div>
      <div class="space-y-1.5">
        <p class="text-[10.5px] font-extrabold uppercase tracking-wider text-amberAcc">🧊 Slow / Dead Stock (30d)</p>
        ${deadHtml}
      </div>
      ${marginHtml ? `<div class="space-y-1.5"><p class="text-[10.5px] font-extrabold uppercase tracking-wider text-gray-400">⚠️ Low Profit Margin (&lt;12%)</p>${marginHtml}</div>` : ''}
    `;
  }

  function renderScannedItems() {
    const wrap = document.getElementById('ai-scan-results-wrap');
    const list = document.getElementById('ai-scan-items-list');
    const cnt = document.getElementById('ai-scan-count');
    if (!wrap || !list) return;
    if (!scannedItems.length) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    if (cnt) cnt.textContent = String(scannedItems.length);

    const prods = B().getState().products || [];
    list.innerHTML = scannedItems.map((it, idx) => {
      const match = prods.find(p => (p.name || '').toLowerCase() === (it.name || '').toLowerCase() || (it.sku && p.sku && p.sku.toLowerCase() === it.sku.toLowerCase()));
      return `
        <div class="bg-obsidian border ${match ? 'border-emeraldAcc/40' : 'border-gold/40'} rounded-xl p-2.5 space-y-1.5">
          <div class="flex items-center justify-between gap-1.5">
            <span class="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full ${match ? 'bg-emeraldAcc/15 text-emeraldAcc' : 'bg-gold/15 text-goldBright'}">${match ? 'RESTOCK EXISTING' : 'NEW PRODUCT'}</span>
            <button type="button" onclick="AurexAI.removeScannedItem(${idx})" class="text-crimsonAcc text-xs px-1.5"><i class="fa-solid fa-trash-can"></i></button>
          </div>
          <input type="text" value="${esc(it.name)}" onchange="AurexAI.editScannedItem(${idx},'name',this.value)" class="w-full bg-card border border-borderDark rounded-lg px-2 py-1 text-xs font-bold text-white" />
          <div class="grid grid-cols-3 gap-1.5">
            <div>
              <span class="text-[9px] text-gray-400">Qty</span>
              <input type="number" min="1" value="${it.qty}" onchange="AurexAI.editScannedItem(${idx},'qty',this.value)" class="w-full bg-card border border-borderDark rounded-lg px-2 py-1 text-xs text-white text-center" />
            </div>
            <div>
              <span class="text-[9px] text-gray-400">Cost (Rs.)</span>
              <input type="number" min="0" value="${it.costPrice}" onchange="AurexAI.editScannedItem(${idx},'costPrice',this.value)" class="w-full bg-card border border-borderDark rounded-lg px-2 py-1 text-xs text-gray-200 text-right" />
            </div>
            <div>
              <span class="text-[9px] text-gray-400">Sell (Rs.)</span>
              <input type="number" min="0" value="${it.sellingPrice}" onchange="AurexAI.editScannedItem(${idx},'sellingPrice',this.value)" class="w-full bg-card border border-borderDark rounded-lg px-2 py-1 text-xs font-bold text-goldBright text-right" />
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  function compressImageToBase64(file, maxDim = 1280) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const ratio = Math.min(maxDim / width, maxDim / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          canvas.getContext('2d').drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          resolve(dataUrl.split(',')[1]);
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  const api = {
    init() {
      try {
        injectAIButtonsAndModal();
      } catch (e) {
        console.warn('AurexAI init note:', e);
      }
    },

    openStudio(tab = 'chat') {
      if (!B().isFeatureEnabled('ai')) {
        B().showToast('Aurex AI is disabled for this shop.', 'error');
        return;
      }
      const p = getProfile();
      const conn = getAiConnectionMode();
      const titleEl = document.getElementById('ai-studio-title');
      const badgeEl = document.getElementById('ai-studio-badge');
      if (titleEl) titleEl.textContent = `${p.aiName} — ${B().getState().settings?.shopName || 'Aurex POS'}`;
      if (badgeEl) {
        badgeEl.textContent = conn.mode === 'worker' ? `🟢 Gemini Cloud (${conn.model}) • Personalized`
          : conn.mode === 'direct' ? `🟢 Personal Gemini Key (${conn.model})`
          : `🟡 Local Smart AI (Connect Gemini Cloud for Vision & Deep AI)`;
      }
      api.setTab(tab);
      B().openModal('modal-aurex-ai');
    },

    closeStudio() {
      B().closeModal('modal-aurex-ai');
    },

    setTab(tab) {
      activeAiTab = tab;
      ['chat', 'scanner', 'stock', 'studio', 'profile'].forEach(t => {
        const btn = document.getElementById('aitab-' + t);
        const pane = document.getElementById('aipane-' + t);
        if (pane) pane.classList.toggle('hidden', t !== tab);
        if (btn) {
          btn.className = t === tab
            ? 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0'
            : 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0';
        }
      });
      if (tab === 'chat') renderChat();
      else if (tab === 'stock') renderStockDoctor();
      else if (tab === 'studio') api.populateStudioSelectors();
      else if (tab === 'profile') api.populateProfileForm();
    },

    quickAsk(text) {
      const inp = document.getElementById('ai-chat-input');
      if (inp) inp.value = text;
      api.sendChat();
    },

    async sendChat() {
      const inp = document.getElementById('ai-chat-input');
      const btn = document.getElementById('ai-chat-send-btn');
      const q = (inp?.value || '').trim();
      if (!q) return;
      inp.value = '';
      chatHistory.push({ role: 'user', text: q });
      chatHistory.push({ role: 'model', text: '⏳ *Thinking...*' });
      renderChat();
      if (btn) btn.disabled = true;

      const contents = buildCleanContents(chatHistory.slice(0, -1).slice(-10));

      const res = await callGemini({
        contents,
        systemInstruction: buildSystemInstruction()
      });

      chatHistory.pop(); // remove Thinking
      if (res.ok) {
        chatHistory.push({ role: 'model', text: res.text });
      } else {
        const errNote = res.error ? `⚠️ *Gemini Cloud Note: ${res.error}*\n\n` : '';
        chatHistory.push({ role: 'model', text: errNote + localSmartAnswer(q) });
      }
      renderChat();
      if (btn) btn.disabled = false;
    },

    async handleBillPhoto(ev) {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      const statusEl = document.getElementById('ai-scan-status');
      const conn = getAiConnectionMode();
      if (conn.mode === 'offline') {
        B().showToast('AI Bill Scanner requires Gemini Cloud (Super Admin) or a Gemini Key in Personalize tab.', 'error');
        return;
      }

      statusEl.classList.remove('hidden');
      statusEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Analyzing supplier bill with Gemini Vision...';

      try {
        const b64 = await compressImageToBase64(file);
        const prompt = `Extract all purchased line items from this supplier invoice/bill image.
Return ONLY valid JSON array (no markdown fences) where each element has:
{"name":"Product Name","qty":1,"costPrice":100,"sellingPrice":130,"category":"General","sku":""}
If sellingPrice is not shown on the bill, set sellingPrice to Math.round(costPrice * 1.25). Use numbers for qty, costPrice, sellingPrice.`;

        const res = await callGemini({
          contents: [{
            role: 'user',
            parts: [
              { text: prompt },
              { inline_data: { mime_type: 'image/jpeg', data: b64 } }
            ]
          }],
          generationConfig: { temperature: 0.1 }
        });

        if (!res.ok) throw new Error(res.error || 'Scan failed');
        const cleaned = res.text.replace(/```json|```/gi, '').trim();
        const match = cleaned.match(/\[[\s\S]*\]/);
        const arr = JSON.parse(match ? match[0] : cleaned);
        if (!Array.isArray(arr) || !arr.length) throw new Error('No items detected on this image');

        scannedItems = arr.map(x => ({
          name: String(x.name || 'Item').trim(),
          qty: Math.max(1, Number(x.qty || 1)),
          costPrice: Math.max(0, Number(x.costPrice || 0)),
          sellingPrice: Math.max(0, Number(x.sellingPrice || Math.round(Number(x.costPrice || 0) * 1.25))),
          category: String(x.category || 'General').trim(),
          sku: String(x.sku || '').trim()
        }));

        statusEl.innerHTML = `<span class="text-emeraldAcc">✅ Extracted ${scannedItems.length} items! Review &amp; Confirm below.</span>`;
        renderScannedItems();
      } catch (err) {
        statusEl.innerHTML = `<span class="text-crimsonAcc">❌ ${esc(err.message)}</span>`;
      }
    },

    editScannedItem(idx, field, val) {
      if (!scannedItems[idx]) return;
      scannedItems[idx][field] = field === 'name' ? String(val || '').trim() : Math.max(0, Number(val || 0));
    },

    removeScannedItem(idx) {
      scannedItems.splice(idx, 1);
      renderScannedItems();
    },

    async commitScannedItems() {
      if (!scannedItems.length) return;
      const prods = B().getState().products || [];
      let totalCost = 0;
      let added = 0, restocked = 0;

      for (const it of scannedItems) {
        if (!it.name || it.qty <= 0) continue;
        totalCost += it.costPrice * it.qty;
        const ex = prods.find(p => (p.name || '').toLowerCase() === it.name.toLowerCase() || (it.sku && p.sku && p.sku.toLowerCase() === it.sku.toLowerCase()));
        if (ex) {
          await B().dbSave('products', {
            stock: Number(ex.stock || 0) + it.qty,
            costPrice: it.costPrice > 0 ? it.costPrice : ex.costPrice,
            sellingPrice: it.sellingPrice > 0 ? it.sellingPrice : ex.sellingPrice
          }, ex.id);
          restocked++;
        } else {
          await B().dbSave('products', {
            name: it.name,
            sku: it.sku || '',
            category: it.category || 'General',
            costPrice: it.costPrice,
            sellingPrice: it.sellingPrice || Math.round(it.costPrice * 1.25) || 100,
            stock: it.qty,
            lowStockAlert: 5
          });
          added++;
        }
      }

      if (document.getElementById('ai-scan-log-exp')?.checked && totalCost > 0) {
        await B().dbSave('transactions', {
          type: 'expense',
          title: `AI Scanned Supplier Bill (${added + restocked} items)`,
          category: 'Stock Purchase',
          amount: totalCost,
          note: `Added ${added} new, restocked ${restocked}`,
          createdAt: Date.now(),
          auto: false
        });
      }

      scannedItems = [];
      renderScannedItems();
      B().showToast(`Saved! ${added} new + ${restocked} restocked!`);
    },

    sendSupplierOrderWA() {
      const a = computeShopAnalytics();
      if (!a.urgentRestock.length) { B().showToast('No urgent items to order!', 'error'); return; }
      const lines = [
        `*${a.shopName} — Stock Reorder List*`,
        `Date: ${new Date().toLocaleDateString('en-LK')}`,
        `--------------------------`,
        ...a.urgentRestock.map((x, i) => `${i + 1}. ${x.name} — Qty: *${x.recOrder}* (Current: ${x.stock})`),
        `--------------------------`,
        `Please confirm availability & prices. Thank you!`
      ].join('\n');
      window.open(`https://wa.me/?text=${encodeURIComponent(lines)}`, '_blank');
    },

    populateStudioSelectors() {
      const sel = document.getElementById('ai-cred-cust');
      if (!sel) return;
      const debtors = (B().getState().customers || []).filter(c => Number(c.balance || 0) > 0);
      sel.innerHTML = debtors.length
        ? debtors.map(c => `<option value="${esc(c.id)}">${esc(c.name)} (${B().fmtRs(c.balance)})</option>`).join('')
        : '<option value="">No pending debtors</option>';
    },

    async draftCreditMessage() {
      const cid = document.getElementById('ai-cred-cust')?.value;
      const tone = document.getElementById('ai-cred-tone')?.value || 'Polite & Friendly';
      const c = (B().getState().customers || []).find(x => x.id === cid);
      const out = document.getElementById('ai-studio-output');
      if (!c || !out) { B().showToast('Select a customer with credit balance', 'error'); return; }

      const s = B().getState().settings || {};
      const p = getProfile();
      out.value = '⏳ Generating personalized message...';

      const res = await callGemini({
        contents: [{
          role: 'user',
          parts: [{
            text: `Write a short WhatsApp payment reminder message (${tone} tone) from "${s.shopName || 'Our Shop'}" to customer "${c.name}" for pending balance ${B().fmtRs(c.balance)}. Shop phone: ${s.shopPhone || ''}. Language: ${p.language}. Ready to send verbatim without quotes.`
          }]
        }],
        systemInstruction: buildSystemInstruction()
      });

      if (res.ok) {
        out.value = res.text;
      } else {
        out.value = `ආයුබෝවන් ${c.name} මහත්මයා/මහත්මිය,\n\n*${s.shopName || 'අපගේ ආයතනයේ'}* ඔබගේ ඉතිරි ගිණුම් ශේෂය *${B().fmtRs(c.balance)}* බව කාරුණිකව මතක් කර සිටිමු. පහසු අවස්ථාවක එය පියවීමට කටයුතු කරන මෙන් ඉල්ලා සිටිමු.\n\nස්තූතියි!\n${s.shopName || ''}${s.shopPhone ? ' • ' + s.shopPhone : ''}`;
      }
    },

    async draftPromoPost() {
      const goal = document.getElementById('ai-promo-goal')?.value || 'Weekend Flash Sale';
      const extra = document.getElementById('ai-promo-extra')?.value.trim() || '';
      const out = document.getElementById('ai-studio-output');
      if (!out) return;
      const a = computeShopAnalytics();
      const s = B().getState().settings || {};
      const p = getProfile();
      out.value = '⏳ Writing catchy promo post...';

      const featured = (goal.includes('Dead') ? a.deadStock : a.topSellers).slice(0, 4).map(x => `${x.name} (${B().fmtRs(x.sellingPrice)})`).join(', ');
      const res = await callGemini({
        contents: [{
          role: 'user',
          parts: [{
            text: `Write a catchy, high-converting WhatsApp/Facebook promo post for "${a.shopName}" (${a.businessType}). Campaign: ${goal}. ${extra ? 'Special detail: ' + extra + '.' : ''} Featured items: ${featured || 'our latest range'}. Phone: ${s.shopPhone || ''}. Address: ${s.shopAddress || ''}. Language: ${p.language}. Include emojis and call-to-action.`
          }]
        }],
        systemInstruction: buildSystemInstruction()
      });

      if (res.ok) {
        out.value = res.text;
      } else {
        out.value = `🔥 *${a.shopName} — විශේෂ දීමනාවක්!* 🔥\n\n${extra ? `✨ ${extra}\n` : ''}${featured ? `🛍️ විශේෂ භාණ්ඩ: ${featured}\n` : ''}\nඅදම පැමිණෙන්න නැත්නම් WhatsApp හරහා ඇණවුම් කරන්න!\n📞 ${s.shopPhone || ''} ${s.shopAddress ? '• 📍 ' + s.shopAddress : ''}`;
      }
    },

    copyStudioOutput() {
      const txt = document.getElementById('ai-studio-output')?.value || '';
      if (!txt) return;
      navigator.clipboard?.writeText(txt);
      B().showToast('Copied to clipboard!');
    },

    sendStudioWhatsApp() {
      const txt = document.getElementById('ai-studio-output')?.value || '';
      if (!txt) return;
      const cid = document.getElementById('ai-cred-cust')?.value;
      const c = (B().getState().customers || []).find(x => x.id === cid);
      const phone = c?.phone ? B().formatPhoneForWA(c.phone) : '';
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(txt)}`, '_blank');
    },

    populateProfileForm() {
      const p = getProfile();
      const conn = getAiConnectionMode();
      const setV = (id, v) => { const e = document.getElementById(id); if (e) e.value = v; };
      setV('aip-name', p.aiName);
      setV('aip-owner', p.ownerCallName);
      setV('aip-lang', p.language);
      setV('aip-tone', p.tone);
      setV('aip-custom', p.customPrompt || '');
      setV('aip-local-key', localStorage.getItem(LS_AI_KEY) || '');

      const pill = document.getElementById('aip-conn-pill');
      if (pill) {
        pill.textContent = conn.mode === 'worker' ? '🟢 Aurex Gemini Cloud' : conn.mode === 'direct' ? '🟢 Personal Gemini Key' : '🟡 Offline Local AI';
      }
    },

    async savePersonalization() {
      const aiProfile = {
        aiName: document.getElementById('aip-name')?.value.trim() || 'Aurex AI',
        ownerCallName: document.getElementById('aip-owner')?.value.trim() || 'Boss',
        language: document.getElementById('aip-lang')?.value || 'Singlish',
        tone: document.getElementById('aip-tone')?.value || 'Friendly Business Partner',
        customPrompt: document.getElementById('aip-custom')?.value.trim() || ''
      };
      localStorage.setItem(LS_AI_PROFILE, JSON.stringify(aiProfile));
      if (!B().isDemoMode()) {
        await B().dbSave('settings', { aiProfile }, 'shop_config');
      }
      chatHistory = [];
      B().showToast('AI Personalization saved!');
    },

    saveLocalKey() {
      const k = (document.getElementById('aip-local-key')?.value || '').trim();
      if (k) localStorage.setItem(LS_AI_KEY, k);
      else localStorage.removeItem(LS_AI_KEY);
      api.populateProfileForm();
      B().showToast(k ? 'Personal Gemini key saved on this device!' : 'Personal key cleared');
    },

    async testConnection() {
      const btn = document.getElementById('aip-test-btn');
      const out = document.getElementById('aip-test-out');
      if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Testing Gemini...'; }
      if (out) { out.classList.remove('hidden'); out.className = 'text-[10.5px] font-mono text-gray-300'; out.textContent = 'Pinging Gemini AI...'; }
      const t0 = Date.now();
      const res = await callGemini({
        contents: [{ role: 'user', parts: [{ text: 'Reply with ONLY the word: OK' }] }]
      });
      if (out) {
        if (res.ok) {
          out.className = 'text-[10.5px] font-mono text-emeraldAcc font-bold';
          out.textContent = `✅ LIVE! Connected via ${res.mode} (${res.model}) in ${Date.now() - t0}ms`;
        } else {
          out.className = 'text-[10.5px] font-mono text-crimsonAcc font-bold';
          out.textContent = `❌ Failed: ${res.error || 'Check Cloudflare GEMINI_API_KEY secret'}`;
        }
      }
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-plug-circle-check mr-1"></i> Test Gemini AI Connection'; }
    },

    // ==================== VOICE BILLING SEARCH ====================
    startVoiceSearch() {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) {
        B().showToast('Voice search requires Chrome / Edge on Android or Desktop.', 'error');
        return;
      }
      const btn = document.getElementById('btn-pos-voice');
      const rec = new SR();
      const p = getProfile();
      rec.lang = p.language === 'English' ? 'en-US' : 'si-LK';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      if (btn) btn.classList.add('animate-pulse', 'border-crimsonAcc', 'text-crimsonAcc');
      B().showToast('🎙️ Listening... Say product name');

      rec.onresult = (ev) => {
        const spoken = (ev.results?.[0]?.[0]?.transcript || '').trim();
        const inp = document.getElementById('pos-search');
        if (inp && spoken) {
          inp.value = spoken;
          if (typeof window.renderPOS === 'function') window.renderPOS();
          const prods = B().getState().products || [];
          const matches = prods.filter(x => (x.name || '').toLowerCase().includes(spoken.toLowerCase()));
          if (matches.length === 1) {
            B().addToCart(matches[0].id);
            inp.value = '';
            if (typeof window.renderPOS === 'function') window.renderPOS();
            B().showToast(`🎙️ Added: ${matches[0].name}`);
          } else {
            B().showToast(`🎙️ Searched: "${spoken}"`);
          }
        }
      };
      rec.onerror = () => B().showToast('Could not hear clearly. Try again.', 'error');
      rec.onend = () => { if (btn) btn.classList.remove('animate-pulse', 'border-crimsonAcc', 'text-crimsonAcc'); };
      rec.start();
    },

    // ==================== CAMERA & MANUAL BARCODE SCANNER ====================
    async openBarcodeScanner(target = 'pos') {
      barcodeScanTarget = target;
      const statusEl = document.getElementById('barcode-status');
      const manual = document.getElementById('barcode-manual-inp');
      if (manual) manual.value = '';
      B().openModal('modal-barcode-scan');

      if (!navigator.mediaDevices?.getUserMedia) {
        if (statusEl) statusEl.textContent = 'Camera unavailable — enter or scan SKU with USB scanner below.';
        return;
      }

      try {
        barcodeStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        const video = document.getElementById('barcode-video');
        video.srcObject = barcodeStream;
        await video.play();

        if ('BarcodeDetector' in window) {
          if (statusEl) statusEl.textContent = '🟢 Scanning live... Align barcode with red line';
          const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'qr_code'] });
          const tick = async () => {
            if (!barcodeStream) return;
            try {
              const codes = await detector.detect(video);
              if (codes && codes.length > 0 && codes[0].rawValue) {
                api.applyScannedCode(codes[0].rawValue);
                return;
              }
            } catch (e) {}
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        } else {
          if (statusEl) statusEl.textContent = 'Camera open — browser lacks native BarcodeDetector; type or USB-scan SKU below.';
        }
      } catch (e) {
        if (statusEl) statusEl.textContent = 'Camera permission denied — type or USB-scan SKU below.';
      }
    },

    closeBarcodeScanner() {
      if (barcodeStream) {
        barcodeStream.getTracks().forEach(t => t.stop());
        barcodeStream = null;
      }
      B().closeModal('modal-barcode-scan');
    },

    applyScannedCode(rawCode) {
      const code = String(rawCode || '').trim();
      if (!code) return;
      api.closeBarcodeScanner();
      const prods = B().getState().products || [];
      const found = prods.find(p => (p.sku || '').trim().toLowerCase() === code.toLowerCase());

      if (barcodeScanTarget === 'pos') {
        if (found) {
          B().addToCart(found.id);
          B().showToast(`✅ Scanned & Added: ${found.name}`);
        } else {
          const inp = document.getElementById('pos-search');
          if (inp) { inp.value = code; if (typeof window.renderPOS === 'function') window.renderPOS(); }
          B().showToast(`SKU "${code}" not found in Stock`, 'error');
        }
      } else {
        const inp = document.getElementById('stock-search');
        if (inp) { inp.value = code; if (typeof window.renderStock === 'function') window.renderStock(); }
      }
    }
  };

  window.AurexAI = api;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(() => api.init(), 120));
  } else {
    setTimeout(() => api.init(), 120);
  }
})();
