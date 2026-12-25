/* ============================================================================
   AUREX SUPER ADMIN v4.0 — PERSONALIZED FOUNDER GEMINI AI CO-PILOT
   Modular zero-risk plugin via window.AurexAdminBridge.
   Hybrid Engine: Cloudflare Worker | Admin Local Gemini Key | Local SaaS AI
   ============================================================================ */
(function () {
  'use strict';

  const B = () => window.AurexAdminBridge;
  const LS_ADMIN_KEY = 'aurex_admin_gemini_key_v4';
  const LS_ADMIN_PROFILE = 'aurex_admin_ai_profile_v4';

  let chatHistory = [];
  const DEFAULT_ADMIN_PROFILE = {
    aiName: 'Aurex Founder AI',
    founderName: 'Charuka',
    companyName: 'Aurex Digital Solutions',
    language: 'Singlish',
    tone: 'SaaS Co-Founder & Growth Partner',
    goals: 'Grow active paid shops in Sri Lanka, reduce churn on expiring licenses, and upsell AI Pro & Annual plans.'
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
    let local = {};
    try { local = JSON.parse(localStorage.getItem(LS_ADMIN_PROFILE) || '{}'); } catch (e) {}
    const cloud = B()?.getState()?.sys?.adminAiProfile || {};
    return { ...DEFAULT_ADMIN_PROFILE, ...cloud, ...local };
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
      if (clean.length === 0 && role !== 'user') continue;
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

  function getConn() {
    const sys = B()?.getState()?.sys || {};
    const workerUrl = resolveWorkerUrl(sys.aiWorkerUrl);
    const localKey = (localStorage.getItem(LS_ADMIN_KEY) || '').trim();
    const model = normalizeAiModel(sys.aiModel);
    if (workerUrl) return { mode: 'worker', workerUrl, model };
    if (localKey) return { mode: 'direct', apiKey: localKey, model };
    return { mode: 'offline', model };
  }

  function computeSaaSMetrics() {
    const st = B().getState();
    const shops = st.shops || [];
    const payments = st.payments || [];
    const renewals = st.renewalRequests || [];

    let active = 0, trial = 0, expiring = 0, locked = 0, mrr = 0;
    const expiringList = [];
    const inactiveList = [];
    const now = Date.now();

    shops.forEach(s => {
      const comp = B().getComputedStatus(s);
      const d = B().daysUntil(s.expiresAt);
      if (comp === 'active') {
        active++;
        const fee = Number(s.monthlyFee || 0);
        if (s.plan === 'Annual') mrr += Math.round(fee / 12);
        else if (s.plan !== 'Lifetime' && s.plan !== 'Trial') mrr += fee;
        if (s.expiresAt && d !== null && d <= 5) {
          expiring++;
          expiringList.push({ ...s, daysLeft: d });
        }
      } else if (comp === 'trial') {
        trial++;
        if (d !== null && d <= 3) expiringList.push({ ...s, daysLeft: d });
      } else {
        locked++;
      }

      if (comp === 'active' && s.lastActiveAt && (now - Number(s.lastActiveAt)) > 7 * 86400000) {
        inactiveList.push({ ...s, idleDays: Math.floor((now - Number(s.lastActiveAt)) / 86400000) });
      }
    });

    const totalCollected = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const unpaidComm = payments.filter(p => Number(p.commissionAmount || 0) > 0 && !p.commissionPaid);
    const unpaidCommTotal = unpaidComm.reduce((sum, p) => sum + Number(p.commissionAmount || 0), 0);
    const pendingRenewals = renewals.filter(r => r.status === 'pending');

    return {
      totalShops: shops.length,
      active, trial, expiring, locked, mrr,
      totalCollected,
      unpaidCommTotal,
      unpaidCommCount: unpaidComm.length,
      pendingRenewals,
      expiringList,
      inactiveList,
      shops
    };
  }

  function buildSystemInstruction() {
    const p = getProfile();
    const m = computeSaaSMetrics();
    const fmt = B().fmtShortRs;
    const langRule = p.language === 'Sinhala' ? 'Always reply in clear natural Sinhala (සිංහල).'
      : p.language === 'Singlish' ? 'Reply in friendly Sri Lankan Sinhala/Singlish mix (mostly Sinhala with crisp English SaaS terms like MRR, Churn, Renewal, Upsell).'
      : 'Reply in sharp, clear executive English.';

    return [
      `You are "${p.aiName}", the personalized Executive AI Co-Pilot for ${p.founderName}, Founder of ${p.companyName} (Aurex POS SaaS Platform, Sri Lanka, LKR Rs.).`,
      `Persona / Tone: ${p.tone}. ${langRule}`,
      p.goals ? `Founder's Goals & Priorities: ${p.goals}` : '',
      `Use ONLY the real live SaaS metrics below. Never invent numbers.`,
      `\n--- LIVE SAAS CONTROL CENTER TELEMETRY ---`,
      `Shops: ${m.totalShops} total | Active: ${m.active} | Trial: ${m.trial} | Expiring (<=5d): ${m.expiring} | Locked/Expired: ${m.locked}`,
      `Estimated MRR: ${fmt(m.mrr)} | All-Time Collected: ${fmt(m.totalCollected)}`,
      `Pending Renewal Slips: ${m.pendingRenewals.length} | Unpaid Agent Commissions: ${fmt(m.unpaidCommTotal)} (${m.unpaidCommCount} entries)`,
      `Expiring Soon: ${m.expiringList.map(s => `${s.shopName} (${s.id}, ${s.daysLeft}d left, ${s.plan})`).join('; ') || 'None'}`,
      `Inactive Active Shops (>7d idle): ${m.inactiveList.map(s => `${s.shopName} (${s.id}, ${s.idleDays}d idle)`).join('; ') || 'None'}`,
      `All Shops Directory: ${m.shops.slice(0, 20).map(s => `${s.id}:${s.shopName}[${s.plan}/${s.status}${s.workspaceId ? '/ws:' + s.workspaceId : ''}]`).join('; ') || 'None yet'}`
    ].filter(Boolean).join('\n');
  }

  function localAdminAnswer(q) {
    const m = computeSaaSMetrics();
    const p = getProfile();
    const fmt = B().fmtShortRs;
    const low = String(q || '').toLowerCase();

    if (/expir|churn|renew|කල්|අලුත්/.test(low)) {
      const list = m.expiringList.map(s => `• **${s.shopName}** (${s.id}) — දින ${s.daysLeft}යි | ${s.plan}`).join('\n') || '• ළඟදී Expire වෙන කඩ නැත ✅';
      return `**Expiring & Renewal Radar (${p.founderName})**\n• Pending Renewal Requests: **${m.pendingRenewals.length}**\n• Locked / Expired Shops: **${m.locked}**\n### ඉක්මනින් අවසන් වන කඩ:\n${list}`;
    }
    if (/comm|agent|partner|කොමිස්/.test(low)) {
      return `**Sales Agent Commission Summary**\n• ගෙවීමට ඉතිරි කොමිස්: **${fmt(m.unpaidCommTotal)}** (${m.unpaidCommCount} entries)\n• Revenue ටැබ් එකෙන් කෙලින්ම Mark Paid කරන්න පුළුවන්.`;
    }
    return `**${p.companyName} — Live SaaS Pulse (${p.founderName})**\n• Active Shops: **${m.active}** / Total: **${m.totalShops}** (Trial: ${m.trial}, Locked: ${m.locked})\n• Est. Monthly MRR: **${fmt(m.mrr)}** | Total Collected: **${fmt(m.totalCollected)}**\n• Pending Renewals: **${m.pendingRenewals.length}** | Expiring (≤5d): **${m.expiring}**\n• Unpaid Agent Commissions: **${fmt(m.unpaidCommTotal)}**\n\n💡 *Local Smart SaaS Analyst මගින් පිළිතුරු දෙන ලදී. Personalize ටැබ් එකේ ඔයාගේ Gemini API Key එක හෝ Worker URL එක දැම්මම සම්පූර්ණ Gemini AI බලය ලැබේ.*`;
  }

  async function callAdminGemini(contents, systemInstruction) {
    const conn = getConn();
    if (conn.mode === 'offline' || !navigator.onLine) return { ok: false, offline: true };
    try {
      let res;
      if (conn.mode === 'direct') {
        const directModels = [...new Set([conn.model, 'gemini-flash-latest', 'gemini-3.5-flash-lite'])];
        for (const dm of directModels) {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(dm)}:generateContent?key=${encodeURIComponent(conn.apiKey)}`;
          res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents,
              systemInstruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined
            })
          });
          if (res.ok || ![404, 429, 503].includes(res.status)) break;
        }
      } else {
        res = await fetch(conn.workerUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            shopId: 'SUPER_ADMIN',
            model: conn.model,
            contents,
            systemInstruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined
          })
        });
      }
      const data = await res.json();
      if (!res.ok) return { ok: false, error: data?.error?.message || data?.error || `HTTP ${res.status}` };
      const text = (data?.candidates?.[0]?.content?.parts || []).map(pt => pt.text || '').join('\n').trim();
      return text ? { ok: true, text } : { ok: false, error: 'Empty AI reply' };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function injectAdminAI() {
    const headerRight = document.querySelector('#admin-shell header .flex.items-center.gap-1\\.5');
    if (headerRight && !document.getElementById('admin-ai-header-btn')) {
      const btn = document.createElement('button');
      btn.id = 'admin-ai-header-btn';
      btn.type = 'button';
      btn.onclick = () => api.open('chat');
      btn.className = 'px-2.5 h-9 rounded-xl bg-gradient-to-r from-[#d4af37]/25 to-[#a855f7]/30 border border-gold/60 text-goldBright font-extrabold text-xs flex items-center gap-1.5 shadow active:scale-95 transition';
      btn.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles"></i><span class="hidden sm:inline">Admin AI</span>`;
      headerRight.insertBefore(btn, headerRight.firstChild);
    }

    if (document.getElementById('modal-admin-ai')) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div id="modal-admin-ai" class="fixed inset-0 z-[65] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
        <div class="bg-card border-t sm:border border-gold/40 rounded-t-3xl sm:rounded-3xl w-full max-w-xl h-[90vh] sm:h-[85vh] flex flex-col overflow-hidden shadow-2xl">
          <div class="p-3.5 border-b border-borderDark flex items-center justify-between bg-gradient-to-r from-obsidian to-[#1c1629]">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-9 h-9 rounded-xl gold-gradient text-obsidian flex items-center justify-center font-black shrink-0"><i class="fa-solid fa-brain"></i></div>
              <div class="min-w-0">
                <h3 id="aai-title" class="text-sm font-extrabold text-white truncate">Aurex Founder AI Co-Pilot</h3>
                <p id="aai-conn" class="text-[10px] text-goldBright font-semibold truncate">Personalized for Charuka</p>
              </div>
            </div>
            <button type="button" onclick="AurexAdminAI.close()" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
          </div>

          <div class="px-3 py-2 bg-obsidian border-b border-borderDark flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <button type="button" id="aaitab-chat" onclick="AurexAdminAI.setTab('chat')" class="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0"><i class="fa-solid fa-comments mr-1"></i>Co-Pilot Chat</button>
            <button type="button" id="aaitab-radar" onclick="AurexAdminAI.setTab('radar')" class="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-radar mr-1"></i>Churn Radar</button>
            <button type="button" id="aaitab-writer" onclick="AurexAdminAI.setTab('writer')" class="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-bullhorn mr-1"></i>Broadcast &amp; Pitch</button>
            <button type="button" id="aaitab-profile" onclick="AurexAdminAI.setTab('profile')" class="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-sliders mr-1"></i>Personalize</button>
          </div>

          <!-- CHAT -->
          <div id="aaipane-chat" class="flex-1 flex flex-col min-h-0">
            <div class="px-3 pt-2.5 pb-1.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              <button type="button" onclick="AurexAdminAI.quickAsk('මගේ Aurex SaaS MRR, Active Shops සහ Growth තත්ත්වය analyze කරලා දෙන්න')" class="px-2.5 py-1 rounded-full bg-obsidian border border-gold/30 text-[10.5px] font-semibold text-goldBright shrink-0">📊 SaaS Health</button>
              <button type="button" onclick="AurexAdminAI.quickAsk('ළඟදී Expire වෙන කඩ මොනාද? එයාලව renew කරගන්න හොඳම strategy එක මොකක්ද?')" class="px-2.5 py-1 rounded-full bg-obsidian border border-borderDark text-[10.5px] font-semibold text-gray-300 shrink-0">⚠️ Expiring Rescue</button>
              <button type="button" onclick="AurexAdminAI.quickAsk('දැනට ඉන්න කඩවලට අලුත් AI Pro සහ Invoices feature එක upsell කරන්න pricing pitch එකක් හදන්න')" class="px-2.5 py-1 rounded-full bg-obsidian border border-borderDark text-[10.5px] font-semibold text-gray-300 shrink-0">🚀 AI Upsell Pitch</button>
            </div>
            <div id="aai-messages" class="flex-1 overflow-y-auto p-3 space-y-2.5 text-xs"></div>
            <div class="p-2.5 border-t border-borderDark bg-obsidian flex items-center gap-2">
              <input id="aai-input" type="text" placeholder="Ask your Founder AI Co-Pilot..." onkeydown="if(event.key==='Enter') AurexAdminAI.send()"
                class="flex-1 bg-card border border-borderDark rounded-xl px-3 py-2.5 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-gold" />
              <button id="aai-send-btn" type="button" onclick="AurexAdminAI.send()" class="px-3.5 py-2.5 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shrink-0"><i class="fa-solid fa-paper-plane"></i></button>
            </div>
          </div>

          <!-- RADAR -->
          <div id="aaipane-radar" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3 text-xs"></div>

          <!-- WRITER -->
          <div id="aaipane-writer" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
              <label class="text-[10px] font-bold uppercase text-gold">What should AI write for you?</label>
              <select id="aai-write-type" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs font-bold text-white">
                <option value="Global Broadcast announcing Aurex POS v4.0 AI & Invoices">Global Broadcast — v4.0 AI &amp; Invoices Launch</option>
                <option value="Polite WhatsApp Renewal Reminder for expiring client shops">WhatsApp Renewal Reminder Template</option>
                <option value="Sales Pitch to onboard new Sri Lankan retail shops to Aurex POS">New Shop Cold WhatsApp Sales Pitch</option>
                <option value="Maintenance / Feature Update Notice for all active shops">System Update / Notice Banner</option>
              </select>
              <input id="aai-write-extra" type="text" placeholder="Extra detail (optional e.g. 20% off Annual Plan)" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
              <button type="button" onclick="AurexAdminAI.generateCopy()" class="w-full py-2.5 rounded-xl gold-gradient text-obsidian font-extrabold text-xs"><i class="fa-solid fa-wand-magic-sparkles mr-1"></i> Generate with Gemini AI</button>
            </div>
            <textarea id="aai-write-out" rows="6" placeholder="Generated announcement or WhatsApp copy..." class="w-full bg-obsidian border border-borderDark rounded-xl p-3 text-xs text-white"></textarea>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" onclick="AurexAdminAI.copyWriter()" class="py-2.5 rounded-xl bg-card border border-borderDark text-gray-200 font-bold text-xs"><i class="fa-solid fa-copy mr-1"></i> Copy Text</button>
              <button type="button" onclick="AurexAdminAI.sendToBroadcast()" class="py-2.5 rounded-xl bg-gold/20 border border-gold/50 text-goldBright font-extrabold text-xs"><i class="fa-solid fa-bullhorn mr-1"></i> Fill Broadcast Tab</button>
            </div>
          </div>

          <!-- PERSONALIZE -->
          <div id="aaipane-profile" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div class="bg-obsidian border border-gold/30 rounded-2xl p-3.5 space-y-3">
              <h4 class="font-extrabold text-goldBright"><i class="fa-solid fa-user-tie mr-1"></i> Personalize Founder AI</h4>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Your Name</label>
                  <input id="aaip-founder" type="text" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">AI Name</label>
                  <input id="aaip-ainame" type="text" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
              </div>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Language</label>
                  <select id="aaip-lang" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-goldBright">
                    <option value="Singlish">Sinhala + English (Singlish)</option>
                    <option value="Sinhala">Pure Sinhala (සිංහල)</option>
                    <option value="English">English</option>
                  </select>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Advisor Role</label>
                  <select id="aaip-tone" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white">
                    <option value="SaaS Co-Founder & Growth Partner">SaaS Co-Founder</option>
                    <option value="Strict CFO & Churn Auditor">Strict CFO &amp; Auditor</option>
                    <option value="Sales & Marketing Strategist">Sales &amp; Marketing Guru</option>
                  </select>
                </div>
              </div>
              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Your SaaS Goals &amp; Custom Instructions</label>
                <textarea id="aaip-goals" rows="3" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white"></textarea>
              </div>
              <button type="button" onclick="AurexAdminAI.saveProfile()" class="w-full py-2.5 rounded-xl gold-gradient text-obsidian font-extrabold text-xs">Save Personalization</button>
            </div>

            <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2">
              <p class="text-[11px] font-bold text-gray-200"><i class="fa-solid fa-key text-gold mr-1"></i> Direct Admin Gemini API Key (Browser Local Only)</p>
              <p class="text-[10px] text-gray-400">Stored strictly in your own browser (never sent to client shops). Works immediately alongside or before Cloudflare Worker setup.</p>
              <div class="flex gap-1.5">
                <input id="aaip-key" type="password" placeholder="AIzaSy... (from aistudio.google.com)" class="flex-1 bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs font-mono text-white" />
                <button type="button" onclick="AurexAdminAI.saveKey()" class="px-3 py-2 rounded-xl bg-gold/20 border border-gold/40 text-goldBright font-bold text-xs">Save Key</button>
              </div>
              <button type="button" id="aaip-test-btn" onclick="AurexAdminAI.testConnection()" class="w-full py-2 rounded-xl bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-extrabold text-xs">
                <i class="fa-solid fa-plug-circle-check mr-1"></i> Test Gemini AI Connection
              </button>
              <p id="aaip-test-out" class="text-[10.5px] font-mono text-gray-400 hidden"></p>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);
  }

  function renderChat() {
    const el = document.getElementById('aai-messages');
    if (!el) return;
    const p = getProfile();
    if (!chatHistory.length) {
      const m = computeSaaSMetrics();
      chatHistory.push({
        role: 'model',
        text: `ආයුබෝවන් **${p.founderName}**! මම **${p.aiName}**. දැනට Active Shops **${m.active}** (MRR: **${B().fmtShortRs(m.mrr)}**) සහ Pending Renewals **${m.pendingRenewals.length}** තියෙනවා. අද මොනවාද analyze කරන්නේ?`
      });
    }
    el.innerHTML = chatHistory.map(m => {
      const isU = m.role === 'user';
      return `<div class="flex ${isU ? 'justify-end' : 'justify-start'}"><div class="${isU ? 'bg-gold text-obsidian font-semibold rounded-2xl rounded-br-sm' : 'bg-obsidian border border-borderDark text-gray-100 rounded-2xl rounded-bl-sm'} px-3.5 py-2.5 max-w-[88%] leading-relaxed">${isU ? esc(m.text) : formatMdLite(m.text)}</div></div>`;
    }).join('');
    el.scrollTop = el.scrollHeight;
  }

  function renderRadar() {
    const el = document.getElementById('aaipane-radar');
    if (!el) return;
    const m = computeSaaSMetrics();
    const fmt = B().fmtShortRs;
    el.innerHTML = `
      <div class="grid grid-cols-3 gap-2">
        <div class="bg-obsidian border border-amberAcc/30 rounded-xl p-2.5 text-center">
          <p class="text-[10px] text-gray-400">Expiring ≤5d</p>
          <p class="text-lg font-black text-amberAcc">${m.expiring}</p>
        </div>
        <div class="bg-obsidian border border-crimsonAcc/30 rounded-xl p-2.5 text-center">
          <p class="text-[10px] text-gray-400">Idle >7d</p>
          <p class="text-lg font-black text-crimsonAcc">${m.inactiveList.length}</p>
        </div>
        <div class="bg-obsidian border border-gold/30 rounded-xl p-2.5 text-center">
          <p class="text-[10px] text-gray-400">Unpaid Comm</p>
          <p class="text-xs font-black text-goldBright mt-1">${fmt(m.unpaidCommTotal)}</p>
        </div>
      </div>

      <div class="space-y-1.5">
        <p class="text-[10.5px] font-extrabold uppercase text-amberAcc">⚠️ Expiring Soon (Follow Up)</p>
        ${m.expiringList.length ? m.expiringList.map(s => `
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5 flex items-center justify-between gap-2">
            <div class="min-w-0">
              <p class="font-bold text-white truncate">${esc(s.shopName)} <span class="font-mono text-gold">(${esc(s.id)})</span></p>
              <p class="text-[10px] text-amberAcc">${s.daysLeft} days left • ${esc(s.plan)}</p>
            </div>
            <button type="button" onclick="AurexAdminAI.close(); sendShopWhatsApp('${esc(s.id)}','reminder')" class="px-2.5 py-1.5 rounded-lg bg-emeraldAcc/15 text-emeraldAcc font-bold text-[10.5px] shrink-0"><i class="fa-brands fa-whatsapp mr-1"></i>Remind</button>
          </div>`).join('') : '<div class="bg-obsidian rounded-xl p-3 text-emeraldAcc text-center font-bold">No shops expiring soon ✅</div>'}
      </div>

      <div class="space-y-1.5">
        <p class="text-[10.5px] font-extrabold uppercase text-crimsonAcc">💤 Inactive Active Shops (Churn Risk)</p>
        ${m.inactiveList.length ? m.inactiveList.map(s => `
          <div class="bg-obsidian border border-borderDark rounded-xl p-2.5 flex items-center justify-between gap-2">
            <div class="min-w-0">
              <p class="font-bold text-white truncate">${esc(s.shopName)} (${esc(s.id)})</p>
              <p class="text-[10px] text-gray-400">Last active ${s.idleDays} days ago</p>
            </div>
            <button type="button" onclick="AurexAdminAI.close(); openServiceDeskModal('${esc(s.id)}')" class="px-2.5 py-1.5 rounded-lg bg-gold/15 text-goldBright font-bold text-[10.5px] shrink-0">Inspect</button>
          </div>`).join('') : '<div class="bg-obsidian rounded-xl p-3 text-gray-400 text-center">All active shops used recently ✅</div>'}
      </div>
    `;
  }

  const api = {
    init() {
      try { injectAdminAI(); } catch (e) { console.warn('AdminAI init:', e); }
    },
    open(tab = 'chat') {
      const p = getProfile();
      const conn = getConn();
      const tEl = document.getElementById('aai-title');
      const cEl = document.getElementById('aai-conn');
      if (tEl) tEl.textContent = p.aiName;
      if (cEl) cEl.textContent = conn.mode === 'direct' ? `🟢 Gemini Direct (${conn.model}) • ${p.founderName}`
        : conn.mode === 'worker' ? `🟢 Gemini Cloud Worker (${conn.model})`
        : `🟡 Local SaaS Analyst (Add Gemini Key in Personalize)`;
      api.setTab(tab);
      B().openModal('modal-admin-ai');
    },
    close() { B().closeModal('modal-admin-ai'); },
    setTab(tab) {
      ['chat', 'radar', 'writer', 'profile'].forEach(t => {
        const b = document.getElementById('aaitab-' + t);
        const pane = document.getElementById('aaipane-' + t);
        if (pane) pane.classList.toggle('hidden', t !== tab);
        if (b) b.className = t === tab
          ? 'px-3 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0'
          : 'px-3 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0';
      });
      if (tab === 'chat') renderChat();
      else if (tab === 'radar') renderRadar();
      else if (tab === 'profile') api.populateProfile();
    },
    quickAsk(q) {
      const i = document.getElementById('aai-input');
      if (i) i.value = q;
      api.send();
    },
    async send() {
      const i = document.getElementById('aai-input');
      const btn = document.getElementById('aai-send-btn');
      const q = (i?.value || '').trim();
      if (!q) return;
      i.value = '';
      chatHistory.push({ role: 'user', text: q });
      chatHistory.push({ role: 'model', text: '⏳ *Analyzing SaaS metrics...*' });
      renderChat();
      if (btn) btn.disabled = true;

      const contents = buildCleanContents(chatHistory.slice(0, -1).slice(-10));
      const res = await callAdminGemini(contents, buildSystemInstruction());
      chatHistory.pop();
      const errNote = (!res.ok && res.error) ? `⚠️ *Gemini Cloud Note: ${res.error}*\n\n` : '';
      chatHistory.push({ role: 'model', text: res.ok ? res.text : (errNote + localAdminAnswer(q)) });
      renderChat();
      if (btn) btn.disabled = false;
    },
    async generateCopy() {
      const type = document.getElementById('aai-write-type')?.value || '';
      const extra = document.getElementById('aai-write-extra')?.value.trim() || '';
      const out = document.getElementById('aai-write-out');
      if (!out) return;
      const p = getProfile();
      out.value = '⏳ Drafting message...';
      const res = await callAdminGemini([{
        role: 'user',
        parts: [{ text: `Write a crisp, high-impact ${type} for ${p.companyName} (Contact: 076 715 2973, charukasithum999@gmail.com). ${extra ? 'Include: ' + extra : ''}. Language: ${p.language}. Ready to copy-paste.` }]
      }], buildSystemInstruction());
      out.value = res.ok ? res.text : `🚀 *Aurex POS v4.0 අලුත්ම අප්ඩේට් එක දැන් ලබාගත හැක!*\n\n✨ Personalized Gemini AI Studio\n🧾 A4 Commercial Invoices & Quotations\n📸 AI Supplier Bill Scanner\n\nවැඩි විස්තර සඳහා WhatsApp කරන්න: *076 715 2973*`;
    },
    copyWriter() {
      const txt = document.getElementById('aai-write-out')?.value || '';
      if (txt) { navigator.clipboard?.writeText(txt); B().showToast('Copied!'); }
    },
    sendToBroadcast() {
      const txt = document.getElementById('aai-write-out')?.value || '';
      if (!txt) return;
      api.close();
      B().switchAdminTab('broadcasts');
      const msgEl = document.getElementById('bc-message');
      if (msgEl) msgEl.value = txt;
      B().showToast('Draft inserted into Global Broadcast!');
    },
    populateProfile() {
      const p = getProfile();
      const setV = (id, v) => { const e = document.getElementById(id); if (e) e.value = v; };
      setV('aaip-founder', p.founderName);
      setV('aaip-ainame', p.aiName);
      setV('aaip-lang', p.language);
      setV('aaip-tone', p.tone);
      setV('aaip-goals', p.goals || '');
      setV('aaip-key', localStorage.getItem(LS_ADMIN_KEY) || '');
    },
    async saveProfile() {
      const adminAiProfile = {
        founderName: document.getElementById('aaip-founder')?.value.trim() || 'Charuka',
        aiName: document.getElementById('aaip-ainame')?.value.trim() || 'Aurex Founder AI',
        companyName: 'Aurex Digital Solutions',
        language: document.getElementById('aaip-lang')?.value || 'Singlish',
        tone: document.getElementById('aaip-tone')?.value || 'SaaS Co-Founder & Growth Partner',
        goals: document.getElementById('aaip-goals')?.value.trim() || ''
      };
      localStorage.setItem(LS_ADMIN_PROFILE, JSON.stringify(adminAiProfile));
      try {
        await B().getDb().collection('aurex_system').doc('config').set({ adminAiProfile }, { merge: true });
      } catch (e) {}
      chatHistory = [];
      B().showToast('Founder AI Personalization saved!');
    },
    saveKey() {
      const k = (document.getElementById('aaip-key')?.value || '').trim();
      if (k) localStorage.setItem(LS_ADMIN_KEY, k);
      else localStorage.removeItem(LS_ADMIN_KEY);
      B().showToast(k ? 'Admin Gemini Key saved locally!' : 'Key cleared');
    },
    async testConnection() {
      const btn = document.getElementById('aaip-test-btn');
      const out = document.getElementById('aaip-test-out');
      if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Testing Gemini...'; }
      if (out) { out.classList.remove('hidden'); out.className = 'text-[10.5px] font-mono text-gray-300'; out.textContent = 'Pinging Gemini AI...'; }
      const t0 = Date.now();
      const res = await callAdminGemini([{ role: 'user', parts: [{ text: 'Reply with ONLY the word: OK' }] }], '');
      if (out) {
        if (res.ok) {
          out.className = 'text-[10.5px] font-mono text-emeraldAcc font-bold';
          out.textContent = `✅ LIVE! Gemini replied OK in ${Date.now() - t0}ms`;
        } else {
          out.className = 'text-[10.5px] font-mono text-crimsonAcc font-bold';
          out.textContent = `❌ Failed: ${res.error || 'Check Cloudflare GEMINI_API_KEY secret'}`;
        }
      }
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-plug-circle-check mr-1"></i> Test Gemini AI Connection'; }
    }
  };

  window.AurexAdminAI = api;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(() => api.init(), 100));
  } else {
    setTimeout(() => api.init(), 100);
  }
})();
