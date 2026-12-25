/* ============================================================================
   AUREX POS v5.1 — CLIENT RBAC, ADMIN-LOCKDOWN & LIVE ONLINE ORDER ENGINE
   1) Custom Username/Password Login & Strict RBAC (aurex_users/{username})
   2) Admin-First Lockdowns (Shop Details, Quick Services, Backups, Bill Actions)
   3) Real-Time Incoming Online Order Alert Popup + Web Audio Chime + Vibration
   4) Live Per-Item POS Stock Verification BEFORE Confirming or Billing
   5) Live Public Order Status Sync (public_order_status/{orderNo})
   ============================================================================ */
(function () {
  'use strict';

  const LS_USER_SESSION = 'aurex_pos_user_v5';
  const LS_SOUND_MUTE = 'aurex_order_sound_muted_v5';
  let activeUser = null;
  let userUnsub = null;
  let ordersUnsub = null;
  let onlineOrders = [];
  let ordersInitialLoaded = false;
  let knownOrderIds = new Set();
  let ordersFilter = 'pending';
  let activeVerifyOrder = null; // { id, orderNo, ..., items: [{id, name, price, qty, origQty}] }
  let audioCtx = null;
  let repeatChimeTimer = null;
  let clientStoreDoc = null;
  let storeDocUnsub = null;
  let watchedStoreSlug = '';
  let autoSyncTimer = null;
  let isSyncingWebStock = false;
  let cwCatalog = [];
  let cwCatFilter = 'all';

  const CLIENT_STORE_THEMES = {
    'baloon-light': { name: 'Baloon Modern Light (Clean Pro + Dark Switch)', bg: '#f6f7f9', card: '#ffffff', text: '#111827', accent: '#2563eb' },
    'baloon-dark': { name: 'Baloon Modern Dark (Sleek Dark + Light Switch)', bg: '#0b0e14', card: '#131822', text: '#f3f4f6', accent: '#3b82f6' },
    'daraz-orange': { name: 'Daraz Orange (Marketplace)', bg: '#f4f4f6', card: '#ffffff', text: '#111827', accent: '#f85606' },
    'ali-red': { name: 'AliExpress Red (Hot Deals)', bg: '#f5f5f7', card: '#ffffff', text: '#111827', accent: '#ff4747' },
    'obsidian-gold': { name: 'Obsidian Gold (Luxury Dark)', bg: '#0b0e14', card: '#131822', text: '#f3f4f6', accent: '#f5b942' },
    'emerald-fresh': { name: 'Emerald Fresh (Grocery/Pharm)', bg: '#f0fdf4', card: '#ffffff', text: '#064e3b', accent: '#059669' },
    'royal-blue': { name: 'Royal Tech (Electronics)', bg: '#0f172a', card: '#1e293b', text: '#f8fafc', accent: '#38bdf8' },
    'rose-boutique': { name: 'Rose Boutique (Fashion/Salon)', bg: '#fff1f2', card: '#ffffff', text: '#4c0519', accent: '#e11d48' },
    'clean-white': { name: 'Clean White (Minimal)', bg: '#f8fafc', card: '#ffffff', text: '#0f172a', accent: '#d97706' }
  };

  const B = () => window.AurexBridge;

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function getDb() {
    if (typeof db !== 'undefined' && db) return db;
    return window.firebase ? window.firebase.firestore() : null;
  }

  function getVault() {
    return B()?.getState()?.shopVault || null;
  }

  function getLocks() {
    const l = getVault()?.clientLocks;
    return {
      lockShopDetails: l?.lockShopDetails !== false,
      lockQuickServices: l?.lockQuickServices !== false,
      lockBillActions: l?.lockBillActions !== false,
      lockBackups: l?.lockBackups !== false,
      lockSecuritySettings: l?.lockSecuritySettings !== false,
      lockWebManager: l?.lockWebManager === true,
      allowLegacyPinLogin: l?.allowLegacyPinLogin !== false
    };
  }

  function hasPerm(permKey) {
    if (!activeUser || B()?.isDemoMode?.()) return true;
    const perms = activeUser.permissions || {};
    return perms[permKey] !== false;
  }

  function canSeeTab(tabKey, featureKey) {
    const featOn = featureKey ? (B()?.isFeatureEnabled?.(featureKey) !== false) : true;
    return featOn && hasPerm(tabKey);
  }

  // ==================== WEB AUDIO API ORDER CHIME ENGINE ====================
  function unlockAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    } catch (e) {}
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach(ev => {
    window.addEventListener(ev, unlockAudio, { passive: true, once: false });
  });

  function isSoundMuted() {
    return localStorage.getItem(LS_SOUND_MUTE) === '1';
  }

  function playOrderChime(force = false) {
    if (!force && isSoundMuted()) return;
    try {
      if (navigator.vibrate) navigator.vibrate([220, 100, 220, 100, 320]);
    } catch (e) {}
    try {
      unlockAudio();
      if (!audioCtx) return;
      const now = audioCtx.currentTime;
      // Crisp 4-note retail shop chime (C6 -> E6 -> G6 -> C7)
      const notes = [1046.5, 1318.5, 1567.98, 2093.0];
      notes.forEach((freq, idx) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.13);
        gain.gain.setValueAtTime(0.001, now + idx * 0.13);
        gain.gain.exponentialRampToValueAtTime(0.32, now + idx * 0.13 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.13 + 0.42);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.13);
        osc.stop(now + idx * 0.13 + 0.45);
      });
    } catch (e) {}
  }

  function stopRepeatChime() {
    if (repeatChimeTimer) { clearTimeout(repeatChimeTimer); repeatChimeTimer = null; }
  }

  // ==================== 1. CUSTOM USERNAME/PASSWORD LOGIN UI ====================
  function injectCustomLoginUI() {
    const loginCard = document.querySelector('#login-screen .bg-card');
    if (!loginCard || document.getElementById('v5-login-tabs')) return;

    const legacyFields = loginCard.querySelector('.space-y-3');
    const legacyBtn = document.getElementById('btn-shop-login');
    if (!legacyFields || !legacyBtn) return;

    const modeTabs = document.createElement('div');
    modeTabs.id = 'v5-login-tabs';
    modeTabs.className = 'grid grid-cols-2 gap-1.5 bg-obsidian border border-borderDark rounded-xl p-1';
    modeTabs.innerHTML = `
      <button type="button" id="v5-ltab-user" onclick="AurexClientV5.setLoginMode('user')" class="py-2 rounded-lg text-xs font-extrabold bg-gold text-obsidian transition">User Login</button>
      <button type="button" id="v5-ltab-shop" onclick="AurexClientV5.setLoginMode('shop')" class="py-2 rounded-lg text-xs font-bold text-gray-400 transition">Shop ID Login</button>
    `;

    const userBox = document.createElement('div');
    userBox.id = 'v5-user-login-box';
    userBox.className = 'space-y-3';
    userBox.innerHTML = `
      <div>
        <label class="text-[11px] font-semibold text-gray-400 block mb-1">Username</label>
        <div class="relative">
          <i class="fa-solid fa-user absolute left-3.5 top-1/2 -translate-y-1/2 text-gold text-xs"></i>
          <input id="v5-login-username" type="text" placeholder="e.g. lakmal_cashier1" autocomplete="username"
            onkeydown="if(event.key==='Enter') AurexClientV5.handleUserLogin()"
            class="w-full bg-obsidian border border-borderDark rounded-xl pl-9 pr-3 py-3 text-sm font-mono font-bold text-white placeholder-gray-500 focus:outline-none focus:border-gold lowercase" />
        </div>
      </div>
      <div>
        <label class="text-[11px] font-semibold text-gray-400 block mb-1">Password</label>
        <div class="relative">
          <i class="fa-solid fa-lock absolute left-3.5 top-1/2 -translate-y-1/2 text-gold text-xs"></i>
          <input id="v5-login-password" type="password" placeholder="Enter Password" autocomplete="current-password"
            onkeydown="if(event.key==='Enter') AurexClientV5.handleUserLogin()"
            class="w-full bg-obsidian border border-borderDark rounded-xl pl-9 pr-10 py-3 text-sm font-bold text-white placeholder-gray-500 focus:outline-none focus:border-gold" />
          <button type="button" onclick="togglePasswordVisibility('v5-login-password','v5-pw-eye')" class="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gold text-xs">
            <i id="v5-pw-eye" class="fa-solid fa-eye"></i>
          </button>
        </div>
      </div>
      <button id="btn-v5-user-login" type="button" onclick="AurexClientV5.handleUserLogin()" class="w-full py-3.5 rounded-xl gold-gradient text-obsidian font-extrabold text-sm shadow-lg shadow-gold/20 active:scale-[0.98] transition flex items-center justify-center gap-2">
        <i class="fa-solid fa-right-to-bracket"></i> Sign In
      </button>
    `;

    legacyFields.id = 'v5-legacy-login-fields';
    loginCard.insertBefore(modeTabs, legacyFields);
    loginCard.insertBefore(userBox, legacyFields);
    api.setLoginMode('user');
  }

  // ==================== 2. STRICT RBAC + ADMIN LOCKDOWN ENGINE ====================
  function applyAccentTheme(theme) {
    const map = {
      emerald: ['16 185 129', '52 211 153'],
      blue: ['59 130 246', '96 165 250'],
      purple: ['168 85 247', '192 132 252'],
      rose: ['244 63 94', '251 113 133']
    };
    const root = document.documentElement;
    if (theme && map[theme]) {
      root.style.setProperty('--c-gold', map[theme][0]);
      root.style.setProperty('--c-gold-bright', map[theme][1]);
    } else {
      root.style.removeProperty('--c-gold');
      root.style.removeProperty('--c-gold-bright');
    }
  }

  function applyV5AccessControl() {
    if (B()?.isDemoMode?.()) return;

    const st = B()?.getState();
    const locks = getLocks();
    applyAccentTheme(st?.settings?.accentTheme || '');

    const tabSpec = [
      { tab: 'pos', navId: 'nav-pos', feat: 'pos', perm: 'tabPOS' },
      { tab: 'customers', navId: 'nav-customers', feat: 'customers', perm: 'tabClients' },
      { tab: 'stock', navId: 'nav-stock', feat: 'stock', perm: 'tabStock' },
      { tab: 'bills', navId: 'nav-bills', feat: 'bills', perm: 'tabBills' },
      { tab: 'bizloans', navId: 'nav-bizloans', feat: 'bizLoans', perm: 'tabLoans' },
      { tab: 'accounts', navId: 'nav-accounts', feat: 'reports', perm: 'tabReports' }
    ];

    const visibleTabs = [];
    tabSpec.forEach(t => {
      const allowed = canSeeTab(t.perm, t.feat);
      const navBtn = document.getElementById(t.navId);
      if (navBtn) navBtn.classList.toggle('hidden', !allowed);
      if (allowed) visibleTabs.push(t.tab);
      else {
        const sec = document.getElementById('tab-' + t.tab);
        if (sec && !sec.classList.contains('hidden')) sec.classList.add('hidden');
      }
    });

    const bottomNav = document.querySelector('#app-shell nav');
    const navGrid = document.querySelector('#app-shell nav > div');
    const cartBar = document.getElementById('pos-cart-bar');

    if (visibleTabs.length <= 1) {
      if (bottomNav) bottomNav.classList.add('hidden');
      if (cartBar) { cartBar.style.bottom = '14px'; }
    } else {
      if (bottomNav) bottomNav.classList.remove('hidden');
      if (navGrid) navGrid.style.gridTemplateColumns = `repeat(${visibleTabs.length}, minmax(0, 1fr))`;
      if (cartBar) { cartBar.style.bottom = ''; }
    }

    const anyVisibleOpen = visibleTabs.some(t => !document.getElementById('tab-' + t)?.classList.contains('hidden'));
    if (!anyVisibleOpen && visibleTabs.length > 0 && typeof window.switchTab === 'function') {
      window.switchTab(visibleTabs[0]);
    }

    const invAllowed = canSeeTab('tabInvoices', 'invoices');
    document.querySelectorAll('[data-feature="invoices"]').forEach(el => el.classList.toggle('hidden', !invAllowed));
    const swBills = document.getElementById('bills-mode-switcher');
    if (swBills) swBills.classList.toggle('hidden', !invAllowed);

    const aiAllowed = canSeeTab('useAI', 'ai');
    document.querySelectorAll('[data-feature="ai"]').forEach(el => el.classList.toggle('hidden', !aiAllowed));

    const waAllowed = canSeeTab('whatsappShare', 'whatsappShare');
    document.querySelectorAll('[data-feature="whatsappShare"]').forEach(el => el.classList.toggle('hidden', !waAllowed));

    const printAllowed = canSeeTab('printReceipt', 'printing');
    document.querySelectorAll('[data-feature="printing"]').forEach(el => el.classList.toggle('hidden', !printAllowed));

    const manageSvcBtn = document.querySelector('#pos-quick-services-wrap button[onclick="openManageServicesModal()"]');
    if (manageSvcBtn) manageSvcBtn.classList.toggle('hidden', locks.lockQuickServices || !hasPerm('openSettings'));

    const discInput = document.getElementById('checkout-discount');
    if (discInput) {
      const discRow = discInput.closest('.flex.items-center.justify-between');
      if (discRow) discRow.classList.toggle('hidden', !hasPerm('giveDiscount'));
      if (!hasPerm('giveDiscount')) discInput.value = 0;
    }
    const allowCredit = hasPerm('allowCreditSale');
    document.getElementById('pay-btn-Partial')?.classList.toggle('hidden', !allowCredit);
    document.getElementById('pay-btn-Credit')?.classList.toggle('hidden', !allowCredit);

    const allowBillEdit = !locks.lockBillActions && hasPerm('editVoidBill');
    const recMgrStrip = document.getElementById('btn-correct-bill')?.closest('.px-3\\.5.py-2');
    if (recMgrStrip) recMgrStrip.classList.toggle('hidden', !allowBillEdit);

    if (!hasPerm('seeCostPrice')) {
      const stockValCard = document.getElementById('stock-sum-value')?.closest('.bg-card');
      if (stockValCard) stockValCard.classList.add('hidden');
      const prodCost = document.getElementById('prod-cost')?.closest('div');
      if (prodCost) prodCost.classList.add('hidden');
      document.getElementById('prod-margin-preview')?.classList.add('hidden');
    }

    if (!hasPerm('seeProfit')) {
      document.getElementById('acc-gross-profit')?.closest('.bg-card')?.classList.add('hidden');
      document.getElementById('acc-net-profit')?.closest('.rounded-2xl')?.classList.add('hidden');
    }

    const vault = getVault();
    const hasSlug = Boolean(vault?.storeSlug);
    const ordersBtn = document.getElementById('v5-orders-header-btn');
    const ordersAllowed = canSeeTab('onlineOrders', 'onlineStore');
    if (ordersBtn) ordersBtn.classList.toggle('hidden', !ordersAllowed);

    const webMgrBtn = document.getElementById('v5-webmgr-header-btn');
    const canManageWeb = hasSlug && !locks.lockWebManager && canSeeTab('manageWebpage', 'onlineStore');
    if (webMgrBtn) webMgrBtn.classList.toggle('hidden', !canManageWeb);

    if (hasSlug && vault.storeSlug !== watchedStoreSlug) {
      startStoreDocWatcher(vault.storeSlug);
    }

    updateUserHeaderBadge();
  }

  function updateUserHeaderBadge() {
    const syncPill = document.getElementById('sync-status-pill');
    if (!syncPill) return;
    let badge = document.getElementById('v5-user-pill');
    if (!activeUser) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.id = 'v5-user-pill';
      badge.className = 'inline-flex items-center gap-1 text-[10px] font-bold text-goldBright bg-gold/10 border border-gold/30 px-2 py-0.5 rounded-full truncate max-w-[130px]';
      syncPill.parentElement.appendChild(badge);
    }
    badge.innerHTML = `<i class="fa-solid fa-user text-[9px]"></i> ${esc(activeUser.displayName || activeUser.username)}`;
  }

  function applySettingsLockdown() {
    if (B()?.isDemoMode?.()) return;
    const locks = getLocks();
    const modal = document.getElementById('modal-settings');
    if (!modal) return;

    if (!hasPerm('openSettings')) {
      openMinimalUserModal();
      return;
    }

    const hideBackup = locks.lockBackups || !B()?.isFeatureEnabled?.('backups');
    modal.querySelectorAll('[data-feature="backups"]').forEach(el => el.classList.toggle('hidden', hideBackup));

    const qsvcBtn = modal.querySelector('button[onclick="openManageServicesModal()"]');
    if (qsvcBtn) qsvcBtn.closest('.bg-obsidian')?.classList.toggle('hidden', locks.lockQuickServices);

    const mgrBtn = modal.querySelector('button[onclick="openManagerSecurityModal()"]');
    if (mgrBtn) mgrBtn.closest('.rounded-2xl')?.classList.toggle('hidden', locks.lockSecuritySettings);

    const shopFields = ['set-shop-name', 'set-biz-type', 'set-shop-phone', 'set-shop-address', 'set-printer-width', 'set-receipt-footer'];
    shopFields.forEach(id => {
      const inp = document.getElementById(id);
      if (inp) {
        inp.disabled = locks.lockShopDetails;
        inp.classList.toggle('opacity-60', locks.lockShopDetails);
      }
    });
    const saveBtn = modal.querySelector('button[onclick="saveSettings()"]');
    if (saveBtn) saveBtn.classList.toggle('hidden', locks.lockShopDetails);

    let lockNotice = document.getElementById('v5-settings-lock-note');
    if (locks.lockShopDetails && saveBtn) {
      if (!lockNotice) {
        lockNotice = document.createElement('div');
        lockNotice.id = 'v5-settings-lock-note';
        lockNotice.className = 'bg-gold/10 border border-gold/30 rounded-xl p-2.5 text-[11px] text-goldBright text-center font-semibold';
        lockNotice.innerHTML = '<i class="fa-solid fa-lock mr-1"></i> Shop branding &amp; system controls are managed by Aurex Admin. Contact Support for changes.';
        saveBtn.parentElement.insertBefore(lockNotice, saveBtn);
      }
      lockNotice.classList.remove('hidden');
    } else if (lockNotice) {
      lockNotice.classList.add('hidden');
    }
  }

  function openMinimalUserModal() {
    B().closeModal('modal-settings');
    let m = document.getElementById('modal-v5-staff-menu');
    if (!m) {
      m = document.createElement('div');
      m.id = 'modal-v5-staff-menu';
      m.className = 'modal-backdrop fixed inset-0 z-[65] hidden bg-black/80 backdrop-blur-sm flex items-center justify-center p-4';
      m.innerHTML = `
        <div class="bg-card border border-borderDark rounded-3xl w-full max-w-xs p-5 space-y-4">
          <div class="flex items-center justify-between">
            <div>
              <h3 id="v5sm-name" class="text-sm font-extrabold text-white">Staff User</h3>
              <p id="v5sm-role" class="text-[11px] text-goldBright font-mono">-</p>
            </div>
            <button type="button" onclick="window.AurexBridge.closeModal('modal-v5-staff-menu')" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
          </div>
          <div class="grid grid-cols-2 gap-2">
            <button type="button" onclick="setAppTheme('dark')" class="py-2.5 rounded-xl bg-obsidian border border-borderDark text-white font-bold text-xs"><i class="fa-solid fa-moon text-gold mr-1"></i>Dark</button>
            <button type="button" onclick="setAppTheme('light')" class="py-2.5 rounded-xl bg-obsidian border border-borderDark text-white font-bold text-xs"><i class="fa-solid fa-sun text-amberAcc mr-1"></i>White</button>
          </div>
          <button type="button" onclick="AurexClientV5.logoutUser()" class="w-full py-3 rounded-xl bg-crimsonAcc/15 border border-crimsonAcc/40 text-crimsonAcc font-extrabold text-xs">
            <i class="fa-solid fa-right-from-bracket mr-1"></i> Sign Out
          </button>
        </div>
      `;
      document.body.appendChild(m);
    }
    document.getElementById('v5sm-name').textContent = activeUser?.displayName || activeUser?.username || 'Staff';
    document.getElementById('v5sm-role').textContent = `@${activeUser?.username || ''} • ${activeUser?.role || 'Staff'}`;
    B().openModal('modal-v5-staff-menu');
  }

  // ==================== 3. LIVE ONLINE ORDERS INBOX + SOUND + STOCK VERIFY POPUP ====================
  function matchLiveProduct(orderItem) {
    const prods = B()?.getState()?.products || [];
    if (!orderItem) return null;
    if (orderItem.id) {
      const byId = prods.find(p => p.id === orderItem.id);
      if (byId) return byId;
    }
    const nm = String(orderItem.name || '').trim().toLowerCase();
    return prods.find(p => String(p.name || '').trim().toLowerCase() === nm) || null;
  }

  function updateSoundBtnUI() {
    const btn = document.getElementById('v5-sound-toggle-btn');
    if (!btn) return;
    const muted = isSoundMuted();
    btn.innerHTML = muted
      ? '<i class="fa-solid fa-volume-xmark text-crimsonAcc"></i>'
      : '<i class="fa-solid fa-volume-high text-emeraldAcc"></i>';
    btn.title = muted ? 'Order Sound OFF (Click to Unmute)' : 'Order Sound ON (Click to Mute)';
  }

  function injectOnlineOrdersUI() {
    const headerRight = document.querySelector('#app-shell header > div:last-child');
    if (headerRight && !document.getElementById('v5-orders-header-btn')) {
      const btn = document.createElement('button');
      btn.id = 'v5-orders-header-btn';
      btn.type = 'button';
      btn.onclick = () => api.openOnlineOrdersModal();
      btn.className = 'hidden relative px-2.5 h-10 rounded-xl bg-emeraldAcc/15 border border-emeraldAcc/50 text-emeraldAcc font-extrabold text-xs flex items-center gap-1.5 active:scale-95 transition';
      btn.innerHTML = `<i class="fa-solid fa-bag-shopping"></i><span id="v5-orders-badge" class="font-mono">0</span>`;
      headerRight.insertBefore(btn, headerRight.firstChild);
    }
    if (headerRight && !document.getElementById('v5-webmgr-header-btn')) {
      const wbtn = document.createElement('button');
      wbtn.id = 'v5-webmgr-header-btn';
      wbtn.type = 'button';
      wbtn.onclick = () => api.openClientWebManager();
      wbtn.className = 'hidden px-2.5 h-10 rounded-xl bg-sky-500/15 border border-sky-400/50 text-sky-300 font-extrabold text-xs flex items-center gap-1.5 active:scale-95 transition';
      wbtn.innerHTML = `<i class="fa-solid fa-store"></i><span class="hidden sm:inline">My Web</span>`;
      wbtn.title = 'Manage Your Online Webpage & Sync Stock';
      headerRight.insertBefore(wbtn, headerRight.firstChild);
    }

    if (document.getElementById('modal-v5-orders')) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <!-- ONLINE ORDERS INBOX MODAL -->
      <div id="modal-v5-orders" class="modal-backdrop fixed inset-0 z-[60] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center">
        <div class="bg-card border-t sm:border border-emeraldAcc/40 rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden">
          <div class="p-3.5 border-b border-borderDark flex items-center justify-between gap-2">
            <h3 class="text-sm font-extrabold text-white flex items-center gap-2"><i class="fa-solid fa-globe text-emeraldAcc"></i> Online Webpage Orders</h3>
            <div class="flex items-center gap-1.5">
              <button type="button" onclick="AurexClientV5.testOrderSound()" title="Test Alert Sound" class="px-2 h-8 rounded-lg bg-obsidian border border-borderDark text-gold text-[10.5px] font-bold"><i class="fa-solid fa-bell"></i></button>
              <button type="button" id="v5-sound-toggle-btn" onclick="AurexClientV5.toggleOrderSound()" class="w-8 h-8 rounded-lg bg-obsidian border border-borderDark flex items-center justify-center text-xs"></button>
              <button type="button" onclick="window.AurexBridge.closeModal('modal-v5-orders')" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
            </div>
          </div>
          <div class="px-3.5 py-2 bg-obsidian border-b border-borderDark flex gap-1.5 overflow-x-auto no-scrollbar">
            <button type="button" id="v5of-pending" onclick="AurexClientV5.setOrdersFilter('pending')" class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amberAcc text-obsidian shrink-0">Pending</button>
            <button type="button" id="v5of-confirmed" onclick="AurexClientV5.setOrdersFilter('confirmed')" class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0">Confirmed</button>
            <button type="button" id="v5of-accepted" onclick="AurexClientV5.setOrdersFilter('accepted')" class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0">Billed</button>
            <button type="button" id="v5of-cancelled" onclick="AurexClientV5.setOrdersFilter('cancelled')" class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0">Cancelled</button>
            <button type="button" id="v5of-all" onclick="AurexClientV5.setOrdersFilter('all')" class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0">All</button>
          </div>
          <div id="v5-orders-list" class="p-3.5 overflow-y-auto space-y-2.5 flex-1 text-xs"></div>
        </div>
      </div>

      <!-- INCOMING ORDER ALERT & LIVE STOCK VERIFICATION POPUP -->
      <div id="modal-v5-verify-order" class="modal-backdrop fixed inset-0 z-[72] hidden bg-black/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-3">
        <div class="bg-card border-t-2 sm:border-2 border-gold rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[94vh] flex flex-col overflow-hidden shadow-2xl">
          <div class="p-3.5 bg-gradient-to-r from-[#1e1a0e] to-[#0f241c] border-b border-gold/40 flex items-center justify-between gap-2">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-10 h-10 rounded-xl gold-gradient text-obsidian flex items-center justify-center text-lg shrink-0 animate-bounce">
                <i class="fa-solid fa-bell"></i>
              </div>
              <div class="min-w-0">
                <h3 id="v5vo-title" class="text-sm font-black text-goldBright truncate">NEW ONLINE ORDER — VERIFY STOCK</h3>
                <p id="v5vo-sub" class="text-[11px] text-gray-200 font-mono truncate">-</p>
              </div>
            </div>
            <button type="button" onclick="AurexClientV5.closeVerifyModal()" class="w-8 h-8 rounded-full bg-obsidian text-gray-300 flex items-center justify-center shrink-0"><i class="fa-solid fa-xmark"></i></button>
          </div>

          <div class="p-4 overflow-y-auto space-y-3 flex-1 text-xs">
            <!-- Customer Details -->
            <div id="v5vo-cust-box" class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-1"></div>

            <!-- Live Stock Verification Alert Banner -->
            <div id="v5vo-stock-banner" class="rounded-2xl p-3 font-bold text-[11.5px]"></div>

            <!-- Per-Item Live Stock Check & Qty Editor -->
            <div class="space-y-2">
              <div class="flex items-center justify-between">
                <span class="text-[10.5px] font-extrabold uppercase text-gold">Ordered Items vs Live Shop Stock</span>
                <button type="button" id="v5vo-match-btn" onclick="AurexClientV5.matchAvailableStock()" class="hidden px-2.5 py-1 rounded-lg bg-amberAcc/20 border border-amberAcc/40 text-amberAcc font-extrabold text-[10px]">
                  <i class="fa-solid fa-wand-magic-sparkles mr-1"></i> Auto-Adjust to Available Stock
                </button>
              </div>
              <div id="v5vo-items-list" class="space-y-2"></div>
            </div>

            <!-- Recalculated Totals -->
            <div class="bg-obsidian border border-gold/30 rounded-2xl p-3 space-y-1">
              <div class="flex justify-between text-gray-400"><span>Items Subtotal</span><span id="v5vo-subtot" class="font-bold text-white">Rs. 0.00</span></div>
              <div class="flex justify-between text-gray-400"><span>Delivery Fee</span><span id="v5vo-delfee" class="font-bold text-white">Rs. 0.00</span></div>
              <div class="flex justify-between text-sm font-black text-goldBright pt-1 border-t border-borderDark"><span>CONFIRMED TOTAL</span><span id="v5vo-total">Rs. 0.00</span></div>
            </div>

            <!-- Shop Verification Note / Reject Reason -->
            <div class="space-y-1.5">
              <label class="text-[10px] font-bold uppercase text-gray-400">Shop Reply / Note (Shown Live on Customer's Webpage)</label>
              <input id="v5vo-note" type="text" placeholder="e.g. All items available! Ready for delivery / bank slip." class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-gold" />
              <div class="flex flex-wrap gap-1 pt-0.5">
                <button type="button" onclick="AurexClientV5.setVerifyNote('All items verified in stock! Please proceed.')" class="px-2 py-1 rounded-lg bg-obsidian border border-emeraldAcc/30 text-emeraldAcc text-[10px] font-semibold">✅ All In Stock</button>
                <button type="button" onclick="AurexClientV5.setVerifyNote('Quantity adjusted to match available shelf stock.')" class="px-2 py-1 rounded-lg bg-obsidian border border-amberAcc/30 text-amberAcc text-[10px] font-semibold">⚠️ Partial Stock</button>
                <button type="button" onclick="AurexClientV5.setVerifyNote('Sorry, requested item(s) are currently out of stock.')" class="px-2 py-1 rounded-lg bg-obsidian border border-crimsonAcc/30 text-crimsonAcc text-[10px] font-semibold">❌ Out of Stock</button>
              </div>
            </div>
          </div>

          <!-- 3 Action Buttons -->
          <div class="p-3.5 border-t border-borderDark bg-obsidian/90 space-y-2">
            <div class="grid grid-cols-2 gap-2">
              <button type="button" id="v5vo-btn-confirm" onclick="AurexClientV5.confirmOrderHold()" class="py-2.5 px-2 rounded-xl bg-blue-500/20 border border-blue-400/50 text-blue-300 font-extrabold text-[11px] flex items-center justify-center gap-1 active:scale-95 transition">
                <i class="fa-solid fa-check-circle"></i> Confirm Stock (Hold)
              </button>
              <button type="button" id="v5vo-btn-bill" onclick="AurexClientV5.confirmAndBillOrder()" class="py-2.5 px-2 rounded-xl bg-emeraldAcc text-obsidian font-extrabold text-[11px] flex items-center justify-center gap-1 shadow active:scale-95 transition">
                <i class="fa-solid fa-cash-register"></i> Confirm &amp; Post Bill
              </button>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" onclick="AurexClientV5.rejectActiveOrder()" class="py-2 px-2 rounded-xl bg-crimsonAcc/15 border border-crimsonAcc/40 text-crimsonAcc font-bold text-[11px] flex items-center justify-center gap-1">
                <i class="fa-solid fa-ban"></i> Decline / Out of Stock
              </button>
              <button type="button" onclick="AurexClientV5.whatsappVerifyOrder()" class="py-2 px-2 rounded-xl bg-card border border-emeraldAcc/40 text-emeraldAcc font-bold text-[11px] flex items-center justify-center gap-1">
                <i class="fa-brands fa-whatsapp"></i> WhatsApp Customer
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    const cwWrap = document.createElement('div');
    cwWrap.id = 'v5-client-web-wrap';
    cwWrap.innerHTML = `
      <!-- CLIENT SELF-MANAGED WEBPAGE STUDIO & AUTO STOCK SYNC (v6.0) -->
      <div id="modal-v5-client-web" class="modal-backdrop fixed inset-0 z-[63] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-3">
        <div class="bg-card border-t sm:border border-sky-400/40 rounded-t-3xl sm:rounded-3xl w-full max-w-xl h-[93vh] sm:h-[90vh] flex flex-col overflow-hidden shadow-2xl">
          <div class="p-3.5 border-b border-borderDark flex items-center justify-between gap-2 bg-obsidian/90">
            <div class="min-w-0">
              <h3 class="text-sm font-extrabold text-white flex items-center gap-2 truncate"><i class="fa-solid fa-store text-sky-400"></i> My Online Shop Manager</h3>
              <p id="v5cw-sync-status" class="text-[10.5px] text-emeraldAcc font-semibold truncate">🟢 Real-Time Stock Auto-Sync Ready</p>
            </div>
            <button type="button" onclick="window.AurexBridge.closeModal('modal-v5-client-web')" class="w-8 h-8 rounded-full bg-card text-gray-400 flex items-center justify-center shrink-0"><i class="fa-solid fa-xmark"></i></button>
          </div>

          <!-- Top Live Link + 1-Tap Stock Sync Strip -->
          <div class="px-3.5 py-2.5 bg-obsidian border-b border-borderDark space-y-2">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <p id="v5cw-url" class="text-[11px] font-mono font-bold text-goldBright truncate flex-1">-</p>
              <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" onclick="AurexClientV5.copyMyWebUrl()" class="px-2 py-1 rounded-lg bg-card border border-borderDark text-gray-200 font-bold text-[10px]"><i class="fa-solid fa-copy mr-1"></i>Copy</button>
                <button type="button" onclick="AurexClientV5.openMyWebLive()" class="px-2 py-1 rounded-lg bg-sky-500/20 border border-sky-400/40 text-sky-300 font-bold text-[10px]"><i class="fa-solid fa-arrow-up-right-from-square mr-1"></i>View</button>
                <button type="button" onclick="AurexClientV5.shareMyWebWA()" class="px-2 py-1 rounded-lg bg-emeraldAcc text-obsidian font-extrabold text-[10px]"><i class="fa-brands fa-whatsapp mr-1"></i>Share</button>
              </div>
            </div>
            <div class="flex items-center justify-between gap-2">
              <div class="flex gap-1.5 overflow-x-auto no-scrollbar">
                <button type="button" id="v5cwtab-design" onclick="AurexClientV5.setClientWebTab('design')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0">1. Look &amp; Banners</button>
                <button type="button" id="v5cwtab-pay" onclick="AurexClientV5.setClientWebTab('pay')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0">2. Delivery &amp; Bank</button>
                <button type="button" id="v5cwtab-catalog" onclick="AurexClientV5.setClientWebTab('catalog')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0">3. Stock &amp; Deals (<span id="v5cw-cat-cnt">0</span>)</button>
              </div>
              <button type="button" id="v5cw-sync-now-btn" onclick="AurexClientV5.syncStockToWebpage(true)" class="px-2.5 py-1.5 rounded-xl bg-emeraldAcc/20 border border-emeraldAcc/50 text-emeraldAcc font-extrabold text-[10.5px] shrink-0 active:scale-95 transition">
                <i class="fa-solid fa-rotate mr-1"></i>Sync Stock
              </button>
            </div>
          </div>

          <div class="p-4 overflow-y-auto flex-1 space-y-3 text-xs">
            <!-- TAB 1: DESIGN & BANNERS -->
            <div id="v5cwpane-design" class="space-y-3">
              <label class="flex items-center justify-between bg-obsidian border border-emeraldAcc/30 rounded-xl px-3 py-2.5 cursor-pointer">
                <div>
                  <p class="font-extrabold text-white">Online Store Open / Live</p>
                  <p class="text-[10px] text-gray-400">Turn OFF anytime to temporarily pause online orders</p>
                </div>
                <input id="v5cw-enabled" type="checkbox" checked class="accent-gold w-5 h-5" />
              </label>

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Storefront Theme Style</label>
                  <select id="v5cw-theme" onchange="AurexClientV5.onClientWebThemeChange()" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-white">
                    ${Object.entries(CLIENT_STORE_THEMES).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join('')}
                  </select>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Brand Accent Color</label>
                  <div class="flex gap-1.5">
                    <input id="v5cw-accent" type="color" value="#f85606" oninput="document.getElementById('v5cw-accent-hex').value=this.value" class="w-11 h-9 rounded-lg bg-obsidian border border-borderDark cursor-pointer" />
                    <input id="v5cw-accent-hex" type="text" value="#f85606" oninput="document.getElementById('v5cw-accent').value=this.value" class="flex-1 bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs font-mono text-white" />
                  </div>
                </div>
              </div>

              <!-- Logo + Hero Cover Banner Uploads -->
              <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
                <p class="text-[10px] font-extrabold uppercase text-sky-300"><i class="fa-solid fa-images mr-1"></i> Shop Logo &amp; Hero Cover Banner</p>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Shop Logo (1-Tap Upload or URL)</label>
                  <div class="flex items-center gap-1.5">
                    <img id="v5cw-logo-prev" src="" alt="" class="hidden w-9 h-9 rounded-lg object-cover border border-gold/40 shrink-0 bg-card" />
                    <input id="v5cw-logo" type="url" placeholder="https://..." oninput="AurexClientV5.refreshCWPreviews()" class="flex-1 min-w-0 bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                    <label class="px-2.5 py-2 rounded-xl bg-sky-500/20 border border-sky-400/50 text-sky-300 font-bold text-[10.5px] cursor-pointer shrink-0">
                      <i class="fa-solid fa-camera"></i>
                      <input type="file" accept="image/*" onchange="AurexClientV5.uploadClientWebMedia('logo', event)" class="hidden" />
                    </label>
                  </div>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Hero Cover Banner (Wide Promo Photo like Daraz)</label>
                  <div class="flex items-center gap-1.5">
                    <img id="v5cw-hero-prev" src="" alt="" class="hidden w-14 h-9 rounded-lg object-cover border border-gold/40 shrink-0 bg-card" />
                    <input id="v5cw-hero" type="url" placeholder="Optional wide banner URL..." oninput="AurexClientV5.refreshCWPreviews()" class="flex-1 min-w-0 bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                    <label class="px-2.5 py-2 rounded-xl bg-sky-500/20 border border-sky-400/50 text-sky-300 font-bold text-[10.5px] cursor-pointer shrink-0">
                      <i class="fa-solid fa-camera"></i>
                      <input type="file" accept="image/*" onchange="AurexClientV5.uploadClientWebMedia('hero', event)" class="hidden" />
                    </label>
                  </div>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Store Display Name *</label>
                  <input id="v5cw-title" type="text" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Promo Badge (Hero)</label>
                  <input id="v5cw-promo-badge" type="text" placeholder="⚡ FLASH DEALS" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-goldBright font-bold" />
                </div>
              </div>

              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Hero Headline / Tagline</label>
                <input id="v5cw-tagline" type="text" placeholder="Best prices &amp; fast delivery — Order online now!" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
              </div>

              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Top Announcement Ribbon (Optional)</label>
                <input id="v5cw-notice" type="text" placeholder="e.g. Same-day delivery • Cash on Delivery Available!" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
              </div>

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">City / Town</label>
                  <input id="v5cw-city" type="text" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Opening Hours</label>
                  <input id="v5cw-hours" type="text" placeholder="Mon-Sat 8:30 AM - 7:30 PM" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Shop Address</label>
                  <input id="v5cw-addr" type="text" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Google Maps Link</label>
                  <input id="v5cw-maps" type="url" placeholder="https://maps.app.goo.gl/..." class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
              </div>

              <div>
                <label class="text-[10px] text-gray-400 block mb-1">About Us (Footer &amp; Menu)</label>
                <textarea id="v5cw-about" rows="2" placeholder="Tell customers about your shop &amp; quality guarantee..." class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white"></textarea>
              </div>
              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Warranty &amp; Return Policy</label>
                <textarea id="v5cw-warranty" rows="2" placeholder="e.g. 6-month warranty on electronics. Keep your Order # / Bill." class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white"></textarea>
              </div>
              <label class="flex items-center justify-between bg-obsidian border border-borderDark rounded-xl px-3 py-2 cursor-pointer">
                <span class="text-[11px] font-bold text-gray-200">Show "or 3 × Rs. XXX Easy Pay" line on cards (Baloon.LK Style)</span>
                <input id="v5cw-inst-hint" type="checkbox" class="accent-gold w-4 h-4 shrink-0" />
              </label>
            </div>

            <!-- TAB 2: DELIVERY, FREE SHIPPING, BANK & AUTO-SYNC -->
            <div id="v5cwpane-pay" class="hidden space-y-3">
              <div class="bg-obsidian border border-emeraldAcc/30 rounded-2xl p-3 space-y-2">
                <p class="text-[10px] font-extrabold uppercase text-emeraldAcc"><i class="fa-solid fa-arrows-rotate mr-1"></i> Automatic POS → Webpage Stock Sync</p>
                <label class="flex items-center justify-between bg-card border border-borderDark rounded-xl px-3 py-2 cursor-pointer">
                  <div>
                    <p class="font-bold text-white text-[11.5px]">Auto-Update Webpage on Every Stock Change</p>
                    <p class="text-[10px] text-gray-400">POS sales, restocks, price edits &amp; photos update live automatically</p>
                  </div>
                  <input id="v5cw-autosync" type="checkbox" checked class="accent-gold w-4 h-4 shrink-0" />
                </label>
                <label class="flex items-center justify-between bg-card border border-borderDark rounded-xl px-3 py-2 cursor-pointer">
                  <div>
                    <p class="font-bold text-white text-[11.5px]">Auto-Publish Newly Added POS Items</p>
                    <p class="text-[10px] text-gray-400">New products added in Stock appear on webpage automatically</p>
                  </div>
                  <input id="v5cw-autonew" type="checkbox" checked class="accent-gold w-4 h-4 shrink-0" />
                </label>
              </div>

              <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
                <p class="text-[10px] font-extrabold uppercase text-goldBright">WhatsApp &amp; Delivery Rules</p>
                <div class="grid grid-cols-3 gap-2">
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">Order WhatsApp</label>
                    <input id="v5cw-wa" type="tel" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                  </div>
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">Delivery Fee (Rs.)</label>
                    <input id="v5cw-delfee" type="number" min="0" value="350" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-goldBright" />
                  </div>
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">Free Del Over Rs.</label>
                    <input id="v5cw-freedel" type="number" min="0" value="0" placeholder="e.g. 5000" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-emeraldAcc" />
                  </div>
                </div>
                <div class="grid grid-cols-3 gap-1.5">
                  <label class="flex items-center gap-1.5 bg-card border border-borderDark rounded-xl p-2 cursor-pointer text-[10.5px] font-semibold">
                    <input id="v5cw-cod" type="checkbox" checked class="accent-gold" /> COD
                  </label>
                  <label class="flex items-center gap-1.5 bg-card border border-borderDark rounded-xl p-2 cursor-pointer text-[10.5px] font-semibold">
                    <input id="v5cw-pickup" type="checkbox" checked class="accent-gold" /> Pickup
                  </label>
                  <label class="flex items-center gap-1.5 bg-card border border-borderDark rounded-xl p-2 cursor-pointer text-[10.5px] font-semibold">
                    <input id="v5cw-showbank" type="checkbox" checked class="accent-gold" /> Bank
                  </label>
                </div>
              </div>

              <div class="bg-obsidian border border-gold/30 rounded-2xl p-3 space-y-2">
                <p class="text-[10px] font-extrabold uppercase text-goldBright">Bank Transfer Details (Checkout)</p>
                <div class="grid grid-cols-2 gap-2">
                  <input id="v5cw-bname" type="text" placeholder="Bank Name" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                  <input id="v5cw-bbranch" type="text" placeholder="Branch" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                </div>
                <div class="grid grid-cols-2 gap-2">
                  <input id="v5cw-bholder" type="text" placeholder="Account Holder Name" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                  <input id="v5cw-bacc" type="text" placeholder="Account Number" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs font-mono font-bold text-goldBright" />
                </div>
                <input id="v5cw-bnote" type="text" placeholder="Transfer instruction note..." class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
              </div>
            </div>

            <!-- TAB 3: STOCK SYNC, PHOTOS & FLASH DEALS -->
            <div id="v5cwpane-catalog" class="hidden space-y-2.5">
              <div class="flex items-center gap-1.5">
                <input id="v5cw-cat-search" type="text" placeholder="Search stock items..." oninput="AurexClientV5.renderClientWebCatalog()" class="flex-1 bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                <select id="v5cw-cat-filter" onchange="AurexClientV5.renderClientWebCatalog()" class="bg-obsidian border border-borderDark rounded-xl px-2 py-2 text-[11px] font-bold text-goldBright">
                  <option value="all">All</option>
                  <option value="on">On Web</option>
                  <option value="off">Hidden</option>
                  <option value="deals">🔥 Deals</option>
                  <option value="oos">Out of Stock</option>
                </select>
              </div>
              <div class="flex items-center justify-between gap-1.5 flex-wrap">
                <span class="text-[10.5px] text-gray-400">Set Old Price &gt; Sell Price for <b class="text-amberAcc">% OFF</b> badge!</span>
                <div class="flex gap-1.5">
                  <button type="button" onclick="AurexClientV5.bulkCWVisibility('instock')" class="px-2 py-1 rounded-lg bg-emeraldAcc/15 text-emeraldAcc font-bold text-[10px]">Show In-Stock</button>
                  <button type="button" onclick="AurexClientV5.bulkCWVisibility('all')" class="px-2 py-1 rounded-lg bg-gold/15 text-goldBright font-bold text-[10px]">Show All</button>
                  <button type="button" onclick="AurexClientV5.bulkCWVisibility('none')" class="px-2 py-1 rounded-lg bg-obsidian border border-borderDark text-gray-400 font-bold text-[10px]">Hide All</button>
                </div>
              </div>
              <div id="v5cw-catalog-list" class="space-y-2"></div>
            </div>
          </div>

          <div class="p-3.5 border-t border-borderDark bg-obsidian/90">
            <button type="button" id="v5cw-save-btn" onclick="AurexClientV5.saveClientWebpage()" class="w-full py-3 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shadow-lg active:scale-95 transition">
              <i class="fa-solid fa-rocket mr-1"></i> Save &amp; Publish Changes to Live Webpage
            </button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);
    document.body.appendChild(cwWrap);
    updateSoundBtnUI();
  }

  async function syncPublicOrderStatus(orderNo, slug, status, confirmedTotal, shopNote, billNo = '') {
    if (!orderNo) return;
    try {
      await getDb().collection('public_order_status').doc(orderNo).set({
        orderNo,
        slug: slug || '',
        status,
        confirmedTotal: Number(confirmedTotal || 0),
        shopNote: String(shopNote || ''),
        billNo: String(billNo || ''),
        updatedAt: Date.now()
      }, { merge: true });
    } catch (e) {
      console.warn('Public order status sync:', e.code || e.message);
    }
  }

  function startOnlineOrdersListener(wsId) {
    if (ordersUnsub) { try { ordersUnsub(); } catch (e) {} ordersUnsub = null; }
    ordersInitialLoaded = false;
    knownOrderIds = new Set();
    const fdb = getDb();
    if (!fdb || !wsId || B()?.isDemoMode?.()) return;

    ordersUnsub = fdb.collection('workspaces').doc(wsId).collection('onlineOrders').onSnapshot(snap => {
      const list = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      onlineOrders = list;

      // Detect BRAND NEW incoming pending orders after initial sync!
      let newestIncoming = null;
      if (ordersInitialLoaded) {
        for (const o of list) {
          if (!knownOrderIds.has(o.id) && o.status === 'pending') {
            newestIncoming = o;
            break;
          }
        }
      }
      list.forEach(o => knownOrderIds.add(o.id));
      ordersInitialLoaded = true;

      const pendingCount = list.filter(o => o.status === 'pending' || o.status === 'confirmed').length;
      const badge = document.getElementById('v5-orders-badge');
      if (badge) badge.textContent = String(pendingCount);
      const btn = document.getElementById('v5-orders-header-btn');
      if (btn) btn.classList.toggle('animate-pulse', list.some(o => o.status === 'pending'));

      if (!document.getElementById('modal-v5-orders')?.classList.contains('hidden')) {
        api.renderOnlineOrders();
      }

      // Trigger Sound + Popup Verification Alert immediately for new incoming order!
      if (newestIncoming && canSeeTab('onlineOrders', 'onlineStore')) {
        playOrderChime();
        stopRepeatChime();
        repeatChimeTimer = setTimeout(() => {
          if (activeVerifyOrder && activeVerifyOrder.id === newestIncoming.id) {
            playOrderChime();
          }
        }, 3200);
        B().showToast(`🔔 New Online Order ${newestIncoming.orderNo || ''} from ${newestIncoming.customerName}!`);
        api.openVerifyOrderModal(newestIncoming.id, true);
      }
    }, () => {});
  }

  function renderVerifyOrderModal() {
    const o = activeVerifyOrder;
    if (!o) return;

    document.getElementById('v5vo-sub').textContent = `${o.orderNo || o.id.slice(-6)} • ${o.paymentMethod || 'COD'} • ${B().fmtDate(o.createdAt)}`;
    document.getElementById('v5vo-cust-box').innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <span class="font-extrabold text-white text-sm">${esc(o.customerName)}</span>
        <a href="tel:${esc(o.customerPhone)}" class="px-2 py-0.5 rounded-lg bg-emeraldAcc/15 text-emeraldAcc font-mono font-bold text-[11px]"><i class="fa-solid fa-phone mr-1"></i>${esc(o.customerPhone)}</a>
      </div>
      ${o.customerAddress ? `<p class="text-[11px] text-gray-300"><i class="fa-solid fa-location-dot text-gold mr-1"></i>${esc(o.customerAddress)}</p>` : ''}
      ${o.customerNote ? `<p class="text-[11px] text-amberAcc"><i class="fa-solid fa-comment-dots mr-1"></i>Note: ${esc(o.customerNote)}</p>` : ''}
    `;

    let hasShortage = false;
    let allMatched = true;

    const itemsHtml = o.items.map((it, idx) => {
      const liveProd = matchLiveProduct(it);
      const liveStock = liveProd ? Number(liveProd.stock || 0) : null;
      let pill = '';
      let borderCls = 'border-borderDark';
      if (liveStock === null) {
        allMatched = false;
        pill = `<span class="px-1.5 py-0.5 rounded bg-gray-700/60 text-gray-300 text-[9.5px] font-bold">⚪ Manual Shelf Check</span>`;
      } else if (liveStock <= 0) {
        hasShortage = true;
        borderCls = 'border-crimsonAcc/60';
        pill = `<span class="px-1.5 py-0.5 rounded bg-crimsonAcc/20 text-crimsonAcc text-[9.5px] font-extrabold">🔴 OUT OF STOCK (Shop: 0)</span>`;
      } else if (it.qty > liveStock) {
        hasShortage = true;
        borderCls = 'border-amberAcc/60';
        pill = `<span class="px-1.5 py-0.5 rounded bg-amberAcc/20 text-amberAcc text-[9.5px] font-extrabold">🟡 ONLY ${liveStock} IN SHOP (Req: ${it.qty})</span>`;
      } else {
        borderCls = 'border-emeraldAcc/40';
        pill = `<span class="px-1.5 py-0.5 rounded bg-emeraldAcc/15 text-emeraldAcc text-[9.5px] font-extrabold">🟢 IN STOCK (Shop: ${liveStock})</span>`;
      }

      return `
        <div class="bg-obsidian border ${borderCls} rounded-xl p-2.5 space-y-1.5">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <p class="font-bold text-white truncate">${esc(it.name)}</p>
              <div class="flex items-center gap-1.5 flex-wrap mt-0.5">
                <span class="text-[10.5px] text-goldBright font-bold">${B().fmtRs(it.price)}</span>
                ${pill}
              </div>
            </div>
            <button type="button" onclick="AurexClientV5.removeVerifyItem(${idx})" title="Remove unavailable item" class="w-7 h-7 rounded-lg bg-crimsonAcc/15 text-crimsonAcc text-xs shrink-0"><i class="fa-solid fa-trash-can"></i></button>
          </div>
          <div class="flex items-center justify-between pt-1 border-t border-borderDark/60">
            <div class="flex items-center gap-1.5">
              <button type="button" onclick="AurexClientV5.adjVerifyQty(${idx}, -1)" class="w-7 h-7 rounded-lg bg-card border border-borderDark text-white font-bold">-</button>
              <span class="w-8 text-center font-extrabold text-white">${it.qty}</span>
              <button type="button" onclick="AurexClientV5.adjVerifyQty(${idx}, 1)" class="w-7 h-7 rounded-lg bg-card border border-borderDark text-gold font-bold">+</button>
            </div>
            <span class="font-extrabold text-white">${B().fmtRs(Number(it.price || 0) * Number(it.qty || 0))}</span>
          </div>
        </div>
      `;
    }).join('');

    document.getElementById('v5vo-items-list').innerHTML = itemsHtml || '<p class="text-center text-crimsonAcc py-4 font-bold">All items removed — decline order instead.</p>';

    const banner = document.getElementById('v5vo-stock-banner');
    const matchBtn = document.getElementById('v5vo-match-btn');
    if (hasShortage) {
      banner.className = 'rounded-2xl p-3 font-bold text-[11.5px] bg-crimsonAcc/15 border border-crimsonAcc/50 text-crimsonAcc';
      banner.innerHTML = '<i class="fa-solid fa-triangle-exclamation mr-1"></i> STOCK SHORTAGE DETECTED! Check physical shelf or adjust/remove red/yellow items before confirming!';
      matchBtn?.classList.remove('hidden');
    } else if (!allMatched) {
      banner.className = 'rounded-2xl p-3 font-bold text-[11.5px] bg-amberAcc/15 border border-amberAcc/40 text-amberAcc';
      banner.innerHTML = '<i class="fa-solid fa-circle-info mr-1"></i> Please double-check physical shelf availability before confirming.';
      matchBtn?.classList.add('hidden');
    } else {
      banner.className = 'rounded-2xl p-3 font-bold text-[11.5px] bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc';
      banner.innerHTML = '<i class="fa-solid fa-circle-check mr-1"></i> LIVE POS STOCK CHECK PASSED — All requested items are available in your shop!';
      matchBtn?.classList.add('hidden');
    }

    const sub = o.items.reduce((s, i) => s + Number(i.price || 0) * Number(i.qty || 0), 0);
    const del = Number(o.deliveryFee || 0);
    const tot = sub + del;
    o.subtotal = sub;
    o.total = tot;
    document.getElementById('v5vo-subtot').textContent = B().fmtRs(sub);
    document.getElementById('v5vo-delfee').textContent = del > 0 ? B().fmtRs(del) : 'Free';
    document.getElementById('v5vo-total').textContent = B().fmtRs(tot);

    // Hide Confirm-Hold if already confirmed
    document.getElementById('v5vo-btn-confirm')?.classList.toggle('hidden', o.status === 'confirmed');
  }

  // ==================== 3B. LIVE STOREFRONT DOC WATCHER & AUTO STOCK SYNC ====================
  function startStoreDocWatcher(slug) {
    if (storeDocUnsub) { try { storeDocUnsub(); } catch (e) {} storeDocUnsub = null; }
    watchedStoreSlug = slug || '';
    clientStoreDoc = null;
    const fdb = getDb();
    if (!fdb || !slug || B()?.isDemoMode?.()) return;

    storeDocUnsub = fdb.collection('public_stores').doc(slug).onSnapshot(doc => {
      if (doc.exists) {
        clientStoreDoc = { id: doc.id, ...doc.data() };
        updateClientWebSyncStatusUI();
      }
    }, () => {});
  }

  function updateClientWebSyncStatusUI() {
    const el = document.getElementById('v5cw-sync-status');
    if (!el || !clientStoreDoc) return;
    const autoOn = clientStoreDoc.autoSyncStock !== false;
    const ts = clientStoreDoc.lastStockSyncAt || clientStoreDoc.updatedAt;
    const when = ts ? B().fmtDate(ts) : 'Never';
    el.textContent = `${autoOn ? '🟢 Auto-Sync ON' : '🟡 Manual Sync'} • Last updated: ${when}`;
  }

  function buildSafePublicProductsFromState(prevProducts = [], autoIncludeNew = true) {
    const prods = B()?.getState()?.products || [];
    const prevMap = {};
    (Array.isArray(prevProducts) ? prevProducts : []).forEach(p => { prevMap[p.id] = p; });

    return prods
      .filter(p => {
        if (p.showOnline === false) return false;
        if (p.showOnline === true) return true;
        if (prevMap[p.id]) return true;
        return autoIncludeNew;
      })
      .map(p => {
        const prev = prevMap[p.id];
        const qty = Math.max(0, Number(p.stock || 0));
        return {
          id: p.id,
          name: p.name || 'Product',
          sku: p.sku || '',
          category: p.category || 'General',
          price: Number(p.sellingPrice || 0),
          comparePrice: Number(p.comparePrice ?? prev?.comparePrice ?? 0),
          description: String(p.description ?? prev?.description ?? '').slice(0, 220),
          isFeatured: Boolean(p.isFeatured !== undefined ? p.isFeatured : prev?.isFeatured),
          inStock: qty > 0,
          stockQty: qty,
          imageUrl: String(p.imageUrl || prev?.imageUrl || '').trim()
        };
      })
      .sort((a, b) => Number(b.inStock) - Number(a.inStock) || a.name.localeCompare(b.name));
  }

  // ==================== 4. LIVE USER WATCHER & HOOK WRAPPERS ====================
  function startUserWatcher(username) {
    if (userUnsub) { try { userUnsub(); } catch (e) {} userUnsub = null; }
    const fdb = getDb();
    if (!fdb || !username) return;
    userUnsub = fdb.collection('aurex_users').doc(username).onSnapshot(doc => {
      if (!doc.exists || doc.data()?.active === false) {
        api.logoutUser('Your user account was disabled by Admin.');
        return;
      }
      activeUser = { username, ...doc.data() };
      localStorage.setItem(LS_USER_SESSION, JSON.stringify({ username, shopId: activeUser.shopId, displayName: activeUser.displayName, role: activeUser.role, permissions: activeUser.permissions }));
      applyV5AccessControl();
    }, () => {});
  }

  function installCoreHooks() {
    const origApply = window.applyShopFeatureFlags;
    if (typeof origApply === 'function' && !window._v5ApplyWrapped) {
      window._v5ApplyWrapped = true;
      window.applyShopFeatureFlags = function () {
        origApply.apply(this, arguments);
        applyV5AccessControl();
      };
    }

    const origSettings = window.openSettingsModal;
    if (typeof origSettings === 'function' && !window._v5SettingsWrapped) {
      window._v5SettingsWrapped = true;
      window.openSettingsModal = function () {
        if (!B()?.isDemoMode?.() && !hasPerm('openSettings')) {
          openMinimalUserModal();
          return;
        }
        origSettings.apply(this, arguments);
        applySettingsLockdown();
      };
    }

    const origCheckout = window.openCheckoutModal;
    if (typeof origCheckout === 'function' && !window._v5CheckoutWrapped) {
      window._v5CheckoutWrapped = true;
      window.openCheckoutModal = function () {
        origCheckout.apply(this, arguments);
        applyV5AccessControl();
      };
    }
    const origReceipt = window.openReceiptModal;
    if (typeof origReceipt === 'function' && !window._v5ReceiptWrapped) {
      window._v5ReceiptWrapped = true;
      window.openReceiptModal = function () {
        origReceipt.apply(this, arguments);
        applyV5AccessControl();
      };
    }

    const origRenderBills = window.renderBills;
    if (typeof origRenderBills === 'function' && !window._v5BillsWrapped) {
      window._v5BillsWrapped = true;
      window.renderBills = function () {
        origRenderBills.apply(this, arguments);
        if (activeUser && hasPerm('onlyOwnTodayBills') && !B()?.isDemoMode?.()) {
          const st = B().getState();
          const todayStr = new Date().toDateString();
          const myToday = (st.bills || []).filter(b =>
            b.createdByUser === activeUser.username &&
            new Date(b.createdAt || 0).toDateString() === todayStr
          );
          const container = document.getElementById('bills-list');
          if (!container) return;
          if (!myToday.length) {
            container.innerHTML = `<div class="text-center py-10 text-xs text-gray-500">No bills issued by you today yet.</div>`;
          } else {
            container.innerHTML = myToday.map(b => `
              <div onclick="openBillById('${b.id}')" class="bg-card border border-borderDark rounded-2xl p-3.5 flex items-center justify-between cursor-pointer">
                <div>
                  <span class="text-sm font-extrabold text-goldBright">${esc(b.billNo)}</span>
                  <p class="text-xs text-white font-medium mt-0.5">${esc(b.customerName || 'Walk-in')}</p>
                </div>
                <div class="text-right">
                  <p class="text-sm font-extrabold text-white">${B().fmtRs(b.total)}</p>
                  <p class="text-[10px] text-emeraldAcc">${esc(b.status || 'Paid')}</p>
                </div>
              </div>`).join('');
          }
        }
      };
    }

    const origDbSave = window.dbSave;
    if (typeof origDbSave === 'function' && !window._v5DbSaveWrapped) {
      window._v5DbSaveWrapped = true;
      const wrappedSave = async function (colName, data, customId) {
        if (colName === 'bills' && activeUser && data && !data.createdByUser) {
          data.createdByUser = activeUser.username;
          data.createdByName = activeUser.displayName || activeUser.username;
        }
        return origDbSave.call(this, colName, data, customId);
      };
      window.dbSave = wrappedSave;
      if (window.AurexBridge && typeof window.AurexBridge.dbSave === 'function') {
        window.AurexBridge.dbSave = wrappedSave;
      }
    }

    const origStartWs = window.startShopWorkspace;
    if (typeof origStartWs === 'function' && !window._v5StartWsWrapped) {
      window._v5StartWsWrapped = true;
      window.startShopWorkspace = async function (session) {
        const res = await origStartWs.apply(this, arguments);
        const wsId = session?.workspaceId || session?.shopId;
        startOnlineOrdersListener(wsId);
        applyV5AccessControl();
        return res;
      };
    }

    const origLegacyLogin = window.handleShopLogin;
    if (typeof origLegacyLogin === 'function' && !window._v5LegacyLoginWrapped) {
      window._v5LegacyLoginWrapped = true;
      window.handleShopLogin = async function () {
        const rawId = (document.getElementById('login-shop-id')?.value || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        if (rawId) {
          try {
            await window.ensureAnonymousAuth();
            const doc = await getDb().collection('aurex_vault').doc(rawId).get();
            if (doc.exists && doc.data()?.clientLocks?.allowLegacyPinLogin === false) {
              if (typeof window.showLoginError === 'function') {
                window.showLoginError('Shop ID login is disabled for this shop. Please use your assigned Username & Password.');
              }
              return;
            }
          } catch (e) {}
        }
        activeUser = null;
        localStorage.removeItem(LS_USER_SESSION);
        return origLegacyLogin.apply(this, arguments);
      };
    }

    const origRenderStock = window.renderStock;
    if (typeof origRenderStock === 'function' && !window._v5StockWrapped) {
      window._v5StockWrapped = true;
      window.renderStock = function () {
        origRenderStock.apply(this, arguments);
        if (!B()?.isDemoMode?.() && !hasPerm('seeCostPrice')) {
          const stockValCard = document.getElementById('stock-sum-value')?.closest('.bg-card');
          if (stockValCard) stockValCard.classList.add('hidden');
          document.querySelectorAll('#stock-list span').forEach(sp => {
            if ((sp.textContent || '').trim().startsWith('Cost:')) {
              sp.classList.add('hidden');
            }
          });
        }
      };
    }

    const origOpenProd = window.openProductModal;
    if (typeof origOpenProd === 'function' && !window._v5ProdModalWrapped) {
      window._v5ProdModalWrapped = true;
      window.openProductModal = function () {
        origOpenProd.apply(this, arguments);
        const hideCost = !B()?.isDemoMode?.() && !hasPerm('seeCostPrice');
        const costWrap = document.getElementById('prod-cost')?.closest('div');
        if (costWrap) costWrap.classList.toggle('hidden', hideCost);
        if (hideCost) document.getElementById('prod-margin-preview')?.classList.add('hidden');
      };
    }

    const origSaveSettings = window.saveSettings;
    if (typeof origSaveSettings === 'function' && !window._v5SaveSetWrapped) {
      window._v5SaveSetWrapped = true;
      window.saveSettings = async function () {
        if (!B()?.isDemoMode?.() && getLocks().lockShopDetails) {
          B().showToast('Shop settings are locked by Aurex Admin.', 'error');
          return;
        }
        return origSaveSettings.apply(this, arguments);
      };
    }

    const origShowLogin = window.showLoginScreenUI;
    if (typeof origShowLogin === 'function' && !window._v5LogoutWrapped) {
      window._v5LogoutWrapped = true;
      window.showLoginScreenUI = function () {
        stopRepeatChime();
        if (userUnsub) { try { userUnsub(); } catch (e) {} userUnsub = null; }
        if (ordersUnsub) { try { ordersUnsub(); } catch (e) {} ordersUnsub = null; }
        if (storeDocUnsub) { try { storeDocUnsub(); } catch (e) {} storeDocUnsub = null; }
        watchedStoreSlug = '';
        clientStoreDoc = null;
        if (autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
        activeUser = null;
        localStorage.removeItem(LS_USER_SESSION);
        return origShowLogin.apply(this, arguments);
      };
    }
  }

  // ==================== PUBLIC API ====================
  const api = {
    init() {
      try {
        injectCustomLoginUI();
        injectOnlineOrdersUI();
        installCoreHooks();
        const saved = JSON.parse(localStorage.getItem(LS_USER_SESSION) || 'null');
        if (saved && saved.username) {
          activeUser = saved;
          setTimeout(() => {
            startUserWatcher(saved.username);
            applyV5AccessControl();
          }, 500);
        }
        setTimeout(() => {
          const shopSession = JSON.parse(localStorage.getItem('aurex_pos_session_v1') || 'null');
          if (shopSession && shopSession.shopId && !B()?.isDemoMode?.()) {
            const wsId = shopSession.workspaceId || shopSession.shopId;
            startOnlineOrdersListener(wsId);
            applyV5AccessControl();
          }
        }, 800);
      } catch (e) {
        console.warn('AurexClientV5 init:', e);
      }
    },

    hasPerm,
    getActiveUser: () => activeUser,

    toggleOrderSound() {
      const next = !isSoundMuted();
      localStorage.setItem(LS_SOUND_MUTE, next ? '1' : '0');
      updateSoundBtnUI();
      if (!next) playOrderChime(true);
      B().showToast(next ? 'Order Alert Sound Muted' : 'Order Alert Sound ON 🔔');
    },

    testOrderSound() {
      playOrderChime(true);
      B().showToast('🔔 Playing incoming order alert chime!');
    },

    setLoginMode(mode) {
      const isUser = mode === 'user';
      document.getElementById('v5-user-login-box')?.classList.toggle('hidden', !isUser);
      document.getElementById('v5-legacy-login-fields')?.classList.toggle('hidden', isUser);
      document.getElementById('btn-shop-login')?.classList.toggle('hidden', isUser);
      const bU = document.getElementById('v5-ltab-user');
      const bS = document.getElementById('v5-ltab-shop');
      if (bU) bU.className = isUser ? 'py-2 rounded-lg text-xs font-extrabold bg-gold text-obsidian transition' : 'py-2 rounded-lg text-xs font-bold text-gray-400 transition';
      if (bS) bS.className = !isUser ? 'py-2 rounded-lg text-xs font-extrabold bg-gold text-obsidian transition' : 'py-2 rounded-lg text-xs font-bold text-gray-400 transition';
    },

    async handleUserLogin() {
      const username = (document.getElementById('v5-login-username')?.value || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '');
      const password = (document.getElementById('v5-login-password')?.value || '').trim();
      if (typeof window.showLoginError === 'function') window.showLoginError('');

      if (!username || !password) {
        window.showLoginError?.('Enter both Username and Password.');
        return;
      }

      const btn = document.getElementById('btn-v5-user-login');
      if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Signing In...'; }

      try {
        await window.ensureAnonymousAuth();
        const fdb = getDb();
        const uSnap = await fdb.collection('aurex_users').doc(username).get();
        if (!uSnap.exists) {
          window.showLoginError?.('Invalid Username or Password.');
          return;
        }
        const u = uSnap.data() || {};
        if (u.active === false) {
          window.showLoginError?.('This user account is disabled. Contact Admin.');
          return;
        }

        const enteredHash = await window.sha256Hex(password);
        if (u.passwordHash !== enteredHash) {
          window.showLoginError?.('Invalid Username or Password.');
          return;
        }

        const devId = window.getOrCreateDeviceId();
        if (u.singleDeviceOnly && u.boundDeviceId && u.boundDeviceId !== devId) {
          window.showLoginError?.('This account is locked to another device. Contact Aurex Admin.');
          return;
        }

        const vSnap = await fdb.collection('aurex_vault').doc(u.shopId).get();
        if (!vSnap.exists) {
          window.showLoginError?.('Linked shop license not found.');
          return;
        }
        const vault = vSnap.data() || {};
        if (vault.status === 'suspended' || (vault.expiresAt && Date.now() > Number(vault.expiresAt))) {
          window.showLockScreenUI?.('Shop License Expired / Locked', 'Please contact shop owner or Aurex Admin to renew.', vault);
          return;
        }

        // Register this device + rich details into Shop Vault so Super Admin Panel shows it live!
        if (typeof window.registerDeviceToVault === 'function') {
          const devReg = await window.registerDeviceToVault(
            u.shopId,
            vault,
            { username, displayName: u.displayName || username, userRole: u.role || 'staff' },
            true
          );
          if (!devReg.ok) {
            window.showLoginError?.(devReg.error || 'Device limit reached. Contact Aurex Admin.');
            return;
          }
        }

        const uUpdate = { lastLoginAt: Date.now() };
        if (u.singleDeviceOnly && !u.boundDeviceId) uUpdate.boundDeviceId = devId;
        else if (!u.singleDeviceOnly) uUpdate.boundDeviceId = devId;
        fdb.collection('aurex_users').doc(username).update(uUpdate).catch(() => {});

        activeUser = { username, ...u };
        localStorage.setItem(LS_USER_SESSION, JSON.stringify({
          username, shopId: u.shopId, displayName: u.displayName, role: u.role, permissions: u.permissions
        }));

        const session = {
          shopId: u.shopId,
          workspaceId: u.workspaceId || vault.workspaceId || u.shopId,
          shopName: vault.shopName || u.shopId,
          billPrefix: vault.billPrefix || 'AX',
          businessType: vault.businessType || 'General Store',
          plan: vault.plan || 'Pro',
          monthlyFee: Number(vault.monthlyFee || 2500),
          expiresAt: vault.expiresAt || null,
          maxDevices: Number(vault.maxDevices || 2),
          loggedInAt: Date.now()
        };
        localStorage.setItem('aurex_pos_session_v1', JSON.stringify(session));
        document.getElementById('v5-login-password').value = '';

        await window.startShopWorkspace(session);
        startUserWatcher(username);
        applyV5AccessControl();
        B().showToast(`Welcome, ${u.displayName || username}!`);
      } catch (err) {
        window.showLoginError?.('Sign-in failed: ' + (err.message || 'Check connection'));
      } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-right-to-bracket"></i> Sign In'; }
      }
    },

    logoutUser(reasonMsg = '') {
      B().closeModal('modal-v5-staff-menu');
      localStorage.removeItem('aurex_pos_session_v1');
      localStorage.removeItem(LS_USER_SESSION);
      window.showLoginScreenUI?.();
      if (reasonMsg) window.showLoginError?.(reasonMsg);
      else B().showToast('Signed out');
    },

    // -------------------- ONLINE ORDERS INBOX & VERIFICATION --------------------
    openOnlineOrdersModal() {
      api.setOrdersFilter(onlineOrders.some(o => o.status === 'pending') ? 'pending' : 'all');
      updateSoundBtnUI();
      B().openModal('modal-v5-orders');
    },

    setOrdersFilter(f) {
      ordersFilter = f;
      ['pending', 'confirmed', 'accepted', 'cancelled', 'all'].forEach(k => {
        const b = document.getElementById('v5of-' + k);
        if (!b) return;
        b.className = k === f
          ? 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-gold text-obsidian shrink-0'
          : 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0';
      });
      api.renderOnlineOrders();
    },

    renderOnlineOrders() {
      const el = document.getElementById('v5-orders-list');
      if (!el) return;
      const list = ordersFilter === 'all' ? onlineOrders : onlineOrders.filter(o => (o.status || 'pending') === ordersFilter);
      if (!list.length) {
        el.innerHTML = `<div class="text-center py-10 text-gray-500">No ${ordersFilter === 'all' ? '' : ordersFilter} online orders.</div>`;
        return;
      }
      el.innerHTML = list.slice(0, 50).map(o => {
        const st = o.status || 'pending';
        const isActionable = st === 'pending' || st === 'confirmed';
        const stCls = st === 'pending' ? 'bg-amberAcc/20 text-amberAcc'
          : st === 'confirmed' ? 'bg-blue-500/20 text-blue-300'
          : st === 'accepted' ? 'bg-emeraldAcc/15 text-emeraldAcc'
          : 'bg-crimsonAcc/15 text-crimsonAcc';
        const stLbl = st === 'pending' ? 'NEEDS STOCK CHECK' : st === 'confirmed' ? 'STOCK CONFIRMED' : st === 'accepted' ? 'BILLED' : 'CANCELLED';

        // Quick live stock check summary badge
        let shortCnt = 0;
        (o.items || []).forEach(it => {
          const p = matchLiveProduct(it);
          if (p && Number(p.stock || 0) < Number(it.qty || 1)) shortCnt++;
        });

        return `
          <div class="bg-obsidian border ${st === 'pending' ? 'border-gold/50' : st === 'confirmed' ? 'border-blue-400/40' : 'border-borderDark opacity-80'} rounded-2xl p-3 space-y-2">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="font-mono font-extrabold text-goldBright">${esc(o.orderNo || o.id.slice(-6))}</span>
                  <span class="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full ${stCls}">${stLbl}</span>
                  ${isActionable && shortCnt > 0 ? `<span class="text-[9.5px] font-extrabold px-1.5 py-0.5 rounded bg-crimsonAcc/20 text-crimsonAcc">⚠️ ${shortCnt} Low/Out</span>` : ''}
                  <span class="text-[9.5px] px-1.5 py-0.5 rounded bg-card text-gray-300">${esc(o.paymentMethod || 'COD')}</span>
                </div>
                <p class="font-bold text-white mt-1">${esc(o.customerName)} • ${esc(o.customerPhone)}</p>
                ${o.customerAddress ? `<p class="text-[10px] text-gray-400">${esc(o.customerAddress)}</p>` : ''}
                <p class="text-[10.5px] text-gray-300 mt-1">${(o.items || []).map(i => `${esc(i.name)} x${i.qty}`).join(', ')}</p>
                ${o.linkedBillNo ? `<p class="text-[10px] text-emeraldAcc font-bold mt-0.5">POS Bill: ${esc(o.linkedBillNo)}</p>` : ''}
              </div>
              <div class="text-right shrink-0">
                <p class="text-sm font-extrabold text-goldBright">${B().fmtRs(o.total)}</p>
              </div>
            </div>
            <div class="flex gap-1.5 pt-1.5 border-t border-borderDark">
              ${isActionable ? `<button type="button" onclick="AurexClientV5.openVerifyOrderModal('${esc(o.id)}', false)" class="flex-1 py-2 rounded-xl gold-gradient text-obsidian font-extrabold text-[11px]"><i class="fa-solid fa-boxes-stacked mr-1"></i> ${st === 'pending' ? 'Verify Stock & Confirm' : 'Open & Post POS Bill'}</button>` : ''}
              <button type="button" onclick="AurexClientV5.whatsappOrder('${esc(o.id)}')" class="px-3 py-2 rounded-xl bg-card border border-emeraldAcc/40 text-emeraldAcc font-bold text-[11px]"><i class="fa-brands fa-whatsapp"></i></button>
            </div>
          </div>`;
      }).join('');
    },

    openVerifyOrderModal(orderId, isAutoPopup = false) {
      const o = onlineOrders.find(x => x.id === orderId);
      if (!o) return;
      activeVerifyOrder = {
        ...JSON.parse(JSON.stringify(o)),
        items: (o.items || []).map(i => ({ ...i, qty: Number(i.qty || 1), origQty: Number(i.qty || 1) }))
      };
      document.getElementById('v5vo-title').textContent = isAutoPopup
        ? '🔔 NEW ONLINE ORDER — CHECK STOCK!'
        : (o.status === 'confirmed' ? '✅ CONFIRMED ORDER — READY TO BILL' : '🔍 VERIFY STOCK & CONFIRM ORDER');
      document.getElementById('v5vo-note').value = o.shopNote || '';
      renderVerifyOrderModal();
      B().openModal('modal-v5-verify-order');
    },

    closeVerifyModal() {
      stopRepeatChime();
      activeVerifyOrder = null;
      B().closeModal('modal-v5-verify-order');
    },

    adjVerifyQty(idx, delta) {
      if (!activeVerifyOrder?.items[idx]) return;
      const next = Number(activeVerifyOrder.items[idx].qty || 1) + delta;
      if (next <= 0) activeVerifyOrder.items.splice(idx, 1);
      else activeVerifyOrder.items[idx].qty = next;
      renderVerifyOrderModal();
    },

    removeVerifyItem(idx) {
      if (!activeVerifyOrder) return;
      activeVerifyOrder.items.splice(idx, 1);
      renderVerifyOrderModal();
    },

    matchAvailableStock() {
      if (!activeVerifyOrder) return;
      const adjusted = [];
      for (const it of activeVerifyOrder.items) {
        const p = matchLiveProduct(it);
        if (!p) { adjusted.push(it); continue; }
        const avail = Math.max(0, Number(p.stock || 0));
        if (avail <= 0) continue; // drop out-of-stock item
        adjusted.push({ ...it, qty: Math.min(it.qty, avail) });
      }
      activeVerifyOrder.items = adjusted;
      document.getElementById('v5vo-note').value = 'Quantities adjusted to match available shop stock.';
      renderVerifyOrderModal();
      B().showToast('Order matched to available shelf stock!');
    },

    setVerifyNote(txt) {
      const inp = document.getElementById('v5vo-note');
      if (inp) inp.value = txt;
    },

    async confirmOrderHold() {
      const o = activeVerifyOrder;
      if (!o || !o.items.length) { B().showToast('Order has no items left — decline it instead.', 'error'); return; }
      const shortItems = o.items.filter(it => {
        const p = matchLiveProduct(it);
        return p && Number(p.stock || 0) < it.qty;
      });
      if (shortItems.length > 0 && !confirm(`⚠️ ${shortItems.length} item(s) show insufficient stock in POS.\nHave you physically verified they are on the shelf?\nPress OK to confirm anyway, or Cancel to adjust quantities.`)) {
        return;
      }

      stopRepeatChime();
      const note = document.getElementById('v5vo-note')?.value.trim() || 'Stock verified & order confirmed! We will prepare your order now.';
      const st = B().getState();
      const wsId = st.shopVault?.workspaceId || B().getActiveShopId();
      const now = Date.now();

      await getDb().collection('workspaces').doc(wsId).collection('onlineOrders').doc(o.id).update({
        status: 'confirmed',
        items: o.items,
        subtotal: o.subtotal,
        total: o.total,
        shopNote: note,
        confirmedAt: now,
        confirmedBy: activeUser?.username || 'shop'
      });
      await syncPublicOrderStatus(o.orderNo, o.slug, 'confirmed', o.total, note, '');

      B().showToast(`Order ${o.orderNo} confirmed! Customer tracker updated LIVE.`);
      if (confirm('Order confirmed! Send confirmation message to customer on WhatsApp?')) {
        api.whatsappVerifyOrder('confirmed');
      }
      api.closeVerifyModal();
      api.renderOnlineOrders();
    },

    async confirmAndBillOrder() {
      const o = activeVerifyOrder;
      if (!o || !o.items.length) { B().showToast('Order has no items left — decline it instead.', 'error'); return; }
      const shortItems = o.items.filter(it => {
        const p = matchLiveProduct(it);
        return p && Number(p.stock || 0) < it.qty;
      });
      if (shortItems.length > 0 && !confirm(`⚠️ ${shortItems.length} item(s) exceed POS stock!\nPress Cancel to adjust quantities, or OK to post POS bill anyway.`)) {
        return;
      }

      stopRepeatChime();
      const note = document.getElementById('v5vo-note')?.value.trim() || 'Stock verified, confirmed & POS bill issued.';
      const st = B().getState();
      const nextNum = (st.settings.lastBillNum || 1000) + 1;
      const prefix = (st.settings.billPrefix || 'AX').toUpperCase();
      const billNo = `${prefix}-${nextNum}`;
      const now = Date.now();

      const items = o.items.map(it => {
        const prod = matchLiveProduct(it);
        return {
          id: prod ? prod.id : (it.id || ('web_' + Math.random().toString(36).slice(2, 6))),
          name: it.name,
          sku: prod?.sku || '',
          costPrice: Number(prod?.costPrice || 0),
          sellingPrice: Number(it.price || 0),
          qty: Number(it.qty || 1),
          isService: !prod
        };
      });
      const subtotal = items.reduce((s, i) => s + i.sellingPrice * i.qty, 0);
      const total = subtotal + Number(o.deliveryFee || 0);
      const totalCost = items.reduce((s, i) => s + i.costPrice * i.qty, 0);

      const billData = {
        billNo,
        customerId: null,
        customerName: o.customerName || 'Online Customer',
        customerPhone: o.customerPhone || '',
        customRef: `Web Order ${o.orderNo || ''} (${o.paymentMethod || 'Online'})`,
        paymentMode: 'Cash',
        status: 'Paid',
        items, subtotal, discount: 0, total, totalCost, paidAmount: total, dueAmount: 0, createdAt: now
      };
      const billId = await B().dbSave('bills', billData);
      await B().dbSave('settings', { lastBillNum: nextNum }, 'shop_config');

      for (const it of items) {
        if (it.isService) continue;
        const prod = (st.products || []).find(p => p.id === it.id);
        if (prod) await B().dbSave('products', { stock: Math.max(0, Number(prod.stock || 0) - it.qty) }, prod.id);
      }

      await B().dbSave('transactions', {
        type: 'sale', title: `Online Order (${billNo})`, category: 'POS Sales', amount: total, note: o.customerName, billId, createdAt: now, auto: true
      });

      const wsId = st.shopVault?.workspaceId || B().getActiveShopId();
      await getDb().collection('workspaces').doc(wsId).collection('onlineOrders').doc(o.id).update({
        status: 'accepted',
        items: o.items,
        subtotal,
        total,
        shopNote: note,
        linkedBillNo: billNo,
        acceptedAt: now
      });
      await syncPublicOrderStatus(o.orderNo, o.slug, 'accepted', total, note, billNo);

      B().showToast(`Order verified & posted as POS Bill ${billNo}!`);
      api.closeVerifyModal();
      api.renderOnlineOrders();
      if (typeof window.openReceiptModal === 'function') {
        window.openReceiptModal({ ...billData, id: billId });
      }
    },

    async rejectActiveOrder() {
      const o = activeVerifyOrder;
      if (!o) return;
      const reason = (document.getElementById('v5vo-note')?.value || '').trim() || prompt('Reason for declining (shown to customer):', 'Sorry, requested item(s) are currently out of stock.');
      if (reason === null) return;

      stopRepeatChime();
      const st = B().getState();
      const wsId = st.shopVault?.workspaceId || B().getActiveShopId();
      await getDb().collection('workspaces').doc(wsId).collection('onlineOrders').doc(o.id).update({
        status: 'cancelled',
        shopNote: reason,
        updatedAt: Date.now()
      });
      await syncPublicOrderStatus(o.orderNo, o.slug, 'cancelled', o.total, reason, '');

      B().showToast(`Order ${o.orderNo} declined & customer tracker updated.`);
      if (confirm('Send polite WhatsApp message to customer explaining why?')) {
        api.whatsappVerifyOrder('cancelled', reason);
      }
      api.closeVerifyModal();
      api.renderOnlineOrders();
    },

    whatsappVerifyOrder(statusMode = '', customReason = '') {
      const o = activeVerifyOrder;
      if (!o) return;
      const s = B().getState().settings || {};
      const note = customReason || document.getElementById('v5vo-note')?.value.trim() || '';
      const msg = statusMode === 'cancelled'
        ? `Hello ${o.customerName},\nRegarding your order *${o.orderNo || ''}* at *${s.shopName || 'our store'}*:\n${note || 'Unfortunately some requested items are currently out of stock.'}\nApologies for the inconvenience!`
        : [
            `Hello ${o.customerName},`,
            `We have checked stock for your order *${o.orderNo || ''}* at *${s.shopName || 'our store'}* ✅`,
            ...o.items.map(i => `• ${i.name} x${i.qty} = ${B().fmtRs(i.price * i.qty)}`),
            `*Confirmed Total: ${B().fmtRs(o.total)}*`,
            note ? `\nNote: ${note}` : '',
            `\nThank you!`
          ].filter(Boolean).join('\n');
      window.open(`https://wa.me/${B().formatPhoneForWA(o.customerPhone)}?text=${encodeURIComponent(msg)}`, '_blank');
    },

    whatsappOrder(orderId) {
      const o = onlineOrders.find(x => x.id === orderId);
      if (!o) return;
      const s = B().getState().settings || {};
      const msg = `Hello ${o.customerName},\nUpdate on your order *${o.orderNo || ''}* (${B().fmtRs(o.total)}) at *${s.shopName || 'our store'}*: Status is *${(o.status || 'pending').toUpperCase()}*.`;
      window.open(`https://wa.me/${B().formatPhoneForWA(o.customerPhone)}?text=${encodeURIComponent(msg)}`, '_blank');
    }
,

    // -------------------- CLIENT SELF-MANAGED WEBPAGE & AUTO STOCK SYNC (v6.0) --------------------
    scheduleAutoWebStockSync() {
      if (B()?.isDemoMode?.()) return;
      const slug = getVault()?.storeSlug;
      if (!slug || !clientStoreDoc) return;
      if (clientStoreDoc.autoSyncStock === false) return;
      if (autoSyncTimer) clearTimeout(autoSyncTimer);
      autoSyncTimer = setTimeout(() => {
        api.syncStockToWebpage(false);
      }, 1800);
    },

    async syncStockToWebpage(manual = false) {
      if (isSyncingWebStock || B()?.isDemoMode?.()) return;
      const vault = getVault();
      const slug = vault?.storeSlug;
      if (!slug) {
        if (manual) B().showToast('No webpage assigned to this shop yet. Contact Aurex Admin.', 'error');
        return;
      }
      const fdb = getDb();
      if (!fdb || !navigator.onLine) {
        if (manual) B().showToast('Internet required to sync webpage stock.', 'error');
        return;
      }

      isSyncingWebStock = true;
      const btn = document.getElementById('v5cw-sync-now-btn');
      if (manual && btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i>Syncing...'; }

      try {
        if (!clientStoreDoc) {
          const snap = await fdb.collection('public_stores').doc(slug).get();
          if (!snap.exists) {
            if (manual) B().showToast('Webpage not initialized yet. Ask Admin to publish once first.', 'error');
            return;
          }
          clientStoreDoc = { id: snap.id, ...snap.data() };
        }
        const autoNew = clientStoreDoc.autoSyncNewItems !== false;
        const publicProducts = buildSafePublicProductsFromState(clientStoreDoc.products || [], autoNew);
        const now = Date.now();
        await fdb.collection('public_stores').doc(slug).update({
          products: publicProducts,
          updatedAt: now,
          lastStockSyncAt: now
        });
        clientStoreDoc.products = publicProducts;
        clientStoreDoc.lastStockSyncAt = now;
        updateClientWebSyncStatusUI();
        if (manual) {
          B().showToast(`✅ Synced ${publicProducts.length} live stock items to your webpage!`);
          if (!document.getElementById('modal-v5-client-web')?.classList.contains('hidden')) {
            api.loadClientWebCatalogFromState();
          }
        }
      } catch (e) {
        console.warn('Web stock sync note:', e);
        if (manual) B().showToast('Sync failed (Ensure Firestore Rules v6 are published): ' + (e.message || e.code), 'error');
      } finally {
        isSyncingWebStock = false;
        if (manual && btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-rotate mr-1"></i>Sync Stock'; }
      }
    },

    getMyStoreUrl() {
      const slug = getVault()?.storeSlug || clientStoreDoc?.slug || '';
      const base = (B()?.getState()?.sysConfig?.storeWorkerUrl || 'https://aurex-pos.charukasithum999.workers.dev').replace(/\/+$/, '');
      return slug ? `${base}/shop/${slug}` : '';
    },

    copyMyWebUrl() {
      const u = api.getMyStoreUrl();
      if (!u) return;
      navigator.clipboard?.writeText(u);
      B().showToast('Store link copied!');
    },

    openMyWebLive() {
      const u = api.getMyStoreUrl();
      if (u) window.open(u + '?fresh=1', '_blank');
    },

    shareMyWebWA() {
      const u = api.getMyStoreUrl();
      const nm = clientStoreDoc?.shopName || B()?.getState()?.settings?.shopName || 'Our Shop';
      if (!u) return;
      const msg = `*${nm} — Order Online!* 🛍️✨\nBrowse our live stock & prices and order anytime:\n${u}`;
      window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
    },

    async openClientWebManager() {
      const vault = getVault();
      const slug = vault?.storeSlug;
      if (!slug) {
        B().showToast('Webpage not activated for this shop yet.', 'error');
        return;
      }
      if (getLocks().lockWebManager || !hasPerm('manageWebpage')) {
        B().showToast('Webpage manager is locked for this user.', 'error');
        return;
      }

      try {
        const snap = await getDb().collection('public_stores').doc(slug).get();
        if (!snap.exists) {
          B().showToast('Ask Aurex Admin to publish your webpage once to initialize it.', 'error');
          return;
        }
        clientStoreDoc = { id: snap.id, ...snap.data() };
      } catch (e) {
        if (!clientStoreDoc) {
          B().showToast('Could not load webpage settings: ' + e.message, 'error');
          return;
        }
      }

      const d = clientStoreDoc;
      const st = B().getState().settings || {};
      document.getElementById('v5cw-url').textContent = api.getMyStoreUrl();
      updateClientWebSyncStatusUI();

      document.getElementById('v5cw-enabled').checked = d.enabled !== false;
      const thKey = CLIENT_STORE_THEMES[d.theme] ? d.theme : 'baloon-light';
      document.getElementById('v5cw-theme').value = thKey;
      const acc = d.accentColor || CLIENT_STORE_THEMES[thKey].accent;
      document.getElementById('v5cw-accent').value = acc;
      document.getElementById('v5cw-accent-hex').value = acc;
      document.getElementById('v5cw-logo').value = d.logoUrl || '';
      document.getElementById('v5cw-hero').value = d.heroBannerUrl || '';
      api.refreshCWPreviews();
      document.getElementById('v5cw-title').value = d.shopName || st.shopName || '';
      document.getElementById('v5cw-promo-badge').value = d.promoBadge || '⚡ LIVE STORE DEALS';
      document.getElementById('v5cw-tagline').value = d.tagline || '';
      document.getElementById('v5cw-notice').value = d.announcement || '';
      document.getElementById('v5cw-city').value = d.city || '';
      document.getElementById('v5cw-hours').value = d.hours || '';
      document.getElementById('v5cw-addr').value = d.address || st.shopAddress || '';
      document.getElementById('v5cw-maps').value = d.googleMapsUrl || '';
      if (document.getElementById('v5cw-about')) document.getElementById('v5cw-about').value = d.aboutText || '';
      if (document.getElementById('v5cw-warranty')) document.getElementById('v5cw-warranty').value = d.warrantyPolicy || '';
      if (document.getElementById('v5cw-inst-hint')) document.getElementById('v5cw-inst-hint').checked = Boolean(d.showInstallmentHint);

      document.getElementById('v5cw-autosync').checked = d.autoSyncStock !== false;
      document.getElementById('v5cw-autonew').checked = d.autoSyncNewItems !== false;
      document.getElementById('v5cw-wa').value = d.whatsapp || st.shopPhone || '';
      document.getElementById('v5cw-delfee').value = d.deliveryFee ?? 350;
      document.getElementById('v5cw-freedel').value = d.freeDeliveryOver ?? 0;
      document.getElementById('v5cw-cod').checked = d.allowCOD !== false;
      document.getElementById('v5cw-pickup').checked = d.allowPickup !== false;
      document.getElementById('v5cw-showbank').checked = d.showBankDetails !== false;
      document.getElementById('v5cw-bname').value = d.bankDetails?.bankName || '';
      document.getElementById('v5cw-bbranch').value = d.bankDetails?.branch || '';
      document.getElementById('v5cw-bholder').value = d.bankDetails?.accountName || '';
      document.getElementById('v5cw-bacc').value = d.bankDetails?.accountNumber || '';
      document.getElementById('v5cw-bnote').value = d.bankDetails?.note || '';

      api.loadClientWebCatalogFromState();
      api.setClientWebTab('design');
      B().openModal('modal-v5-client-web');
    },

    setClientWebTab(tab) {
      ['design', 'pay', 'catalog'].forEach(t => {
        document.getElementById('v5cwpane-' + t)?.classList.toggle('hidden', t !== tab);
        const b = document.getElementById('v5cwtab-' + t);
        if (b) b.className = t === tab
          ? 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0'
          : 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0';
      });
    },

    onClientWebThemeChange() {
      const k = document.getElementById('v5cw-theme')?.value;
      const th = CLIENT_STORE_THEMES[k];
      if (th) {
        document.getElementById('v5cw-accent').value = th.accent;
        document.getElementById('v5cw-accent-hex').value = th.accent;
      }
    },

    refreshCWPreviews() {
      const logo = (document.getElementById('v5cw-logo')?.value || '').trim();
      const lImg = document.getElementById('v5cw-logo-prev');
      if (lImg) { if (logo) { lImg.src = logo; lImg.classList.remove('hidden'); } else { lImg.src = ''; lImg.classList.add('hidden'); } }
      const hero = (document.getElementById('v5cw-hero')?.value || '').trim();
      const hImg = document.getElementById('v5cw-hero-prev');
      if (hImg) { if (hero) { hImg.src = hero; hImg.classList.remove('hidden'); } else { hImg.src = ''; hImg.classList.add('hidden'); } }
    },

    async uploadClientWebMedia(kind, ev) {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      B().showToast(kind === 'logo' ? 'Uploading shop logo...' : 'Uploading hero cover banner...');
      try {
        const url = await B().uploadPhotoToCloudinary(file, 'branding', kind === 'logo' ? 512 : 1280);
        document.getElementById(kind === 'logo' ? 'v5cw-logo' : 'v5cw-hero').value = url;
        api.refreshCWPreviews();
        B().showToast('Uploaded! Tap Save & Publish below to go live.');
      } catch (e) {
        B().showToast(e.message || 'Upload failed', 'error');
      }
    },

    loadClientWebCatalogFromState() {
      const prods = B()?.getState()?.products || [];
      const prevMap = {};
      (clientStoreDoc?.products || []).forEach(p => { prevMap[p.id] = p; });
      const autoNew = clientStoreDoc?.autoSyncNewItems !== false;

      cwCatalog = prods.map(p => {
        const prev = prevMap[p.id];
        const show = p.showOnline === false ? false : (p.showOnline === true ? true : (prev ? true : autoNew));
        return {
          id: p.id,
          name: p.name || 'Item',
          sku: p.sku || '',
          category: p.category || 'General',
          price: Number(p.sellingPrice || 0),
          comparePrice: Number(p.comparePrice ?? prev?.comparePrice ?? 0),
          description: p.description ?? prev?.description ?? '',
          isFeatured: Boolean(p.isFeatured !== undefined ? p.isFeatured : prev?.isFeatured),
          stock: Math.max(0, Number(p.stock || 0)),
          imageUrl: String(p.imageUrl || prev?.imageUrl || '').trim(),
          showOnline: show
        };
      }).sort((a, b) => a.name.localeCompare(b.name));
      api.renderClientWebCatalog();
    },

    renderClientWebCatalog() {
      const el = document.getElementById('v5cw-catalog-list');
      if (!el) return;
      const onCount = cwCatalog.filter(x => x.showOnline).length;
      const cntEl = document.getElementById('v5cw-cat-cnt');
      if (cntEl) cntEl.textContent = `${onCount}/${cwCatalog.length}`;

      const q = (document.getElementById('v5cw-cat-search')?.value || '').toLowerCase().trim();
      const f = document.getElementById('v5cw-cat-filter')?.value || 'all';

      const list = cwCatalog.filter(x => {
        if (q && !x.name.toLowerCase().includes(q) && !x.category.toLowerCase().includes(q) && !x.sku.toLowerCase().includes(q)) return false;
        if (f === 'on') return x.showOnline;
        if (f === 'off') return !x.showOnline;
        if (f === 'deals') return x.isFeatured || x.comparePrice > x.price;
        if (f === 'oos') return x.stock <= 0;
        return true;
      });

      if (!list.length) {
        el.innerHTML = `<div class="text-center py-6 text-gray-500">No matching products found.</div>`;
        return;
      }

      el.innerHTML = list.map(it => {
        const idx = cwCatalog.findIndex(x => x.id === it.id);
        const discPct = it.comparePrice > it.price ? Math.round(((it.comparePrice - it.price) / it.comparePrice) * 100) : 0;
        return `
          <div class="bg-obsidian border ${it.showOnline ? 'border-emeraldAcc/40' : 'border-borderDark opacity-65'} rounded-xl p-2.5 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <label class="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                <input type="checkbox" ${it.showOnline ? 'checked' : ''} onchange="AurexClientV5.toggleCWItem(${idx}, 'showOnline', this.checked)" class="accent-gold w-4 h-4 shrink-0" />
                ${it.imageUrl
                  ? `<img src="${esc(it.imageUrl)}" alt="" onerror="this.style.display='none'" class="w-10 h-10 rounded-lg object-cover border border-gold/30 shrink-0 bg-card" />`
                  : `<div class="w-10 h-10 rounded-lg bg-card border border-borderDark flex items-center justify-center text-gray-500 text-xs shrink-0"><i class="fa-regular fa-image"></i></div>`}
                <div class="min-w-0">
                  <p class="font-bold text-white truncate">${esc(it.name)}</p>
                  <p class="text-[10px] text-gray-400">Stock: <b class="${it.stock > 0 ? 'text-emeraldAcc' : 'text-crimsonAcc'}">${it.stock}</b> • <b class="text-goldBright">${B().fmtRs(it.price)}</b>${discPct > 0 ? ` <span class="text-amberAcc font-bold">(-${discPct}%)</span>` : ''}</p>
                </div>
              </label>
              <label class="px-2 py-1.5 rounded-lg bg-sky-500/20 border border-sky-400/50 text-sky-300 font-bold text-[10px] cursor-pointer shrink-0">
                <i class="fa-solid fa-camera"></i>
                <input type="file" accept="image/*" onchange="AurexClientV5.uploadCWItemPhoto(${idx}, event)" class="hidden" />
              </label>
            </div>
            <div class="flex items-center justify-between gap-2 pt-1 border-t border-borderDark/60">
              <label class="flex items-center gap-1.5 text-[10.5px] font-bold ${it.isFeatured ? 'text-amberAcc' : 'text-gray-400'} cursor-pointer">
                <input type="checkbox" ${it.isFeatured ? 'checked' : ''} onchange="AurexClientV5.toggleCWItem(${idx}, 'isFeatured', this.checked)" class="accent-gold w-3.5 h-3.5" /> 🔥 Hot Deal
              </label>
              <div class="flex items-center gap-1">
                <span class="text-[10px] text-gray-400">Old Rs:</span>
                <input type="number" min="0" value="${it.comparePrice || ''}" placeholder="0" onchange="AurexClientV5.setCWComparePrice(${idx}, this.value)"
                  class="w-20 bg-card border border-borderDark rounded-lg px-2 py-1 text-[11px] text-right text-gray-200" />
              </div>
            </div>
          </div>`;
      }).join('');
    },

    async toggleCWItem(idx, field, val) {
      if (!cwCatalog[idx]) return;
      cwCatalog[idx][field] = Boolean(val);
      api.renderClientWebCatalog();
      // Persist directly onto POS product doc so future auto-syncs remember it!
      await B().dbSave('products', { [field]: Boolean(val) }, cwCatalog[idx].id);
    },

    async setCWComparePrice(idx, val) {
      if (!cwCatalog[idx]) return;
      const num = Math.max(0, Number(val || 0));
      cwCatalog[idx].comparePrice = num;
      api.renderClientWebCatalog();
      await B().dbSave('products', { comparePrice: num }, cwCatalog[idx].id);
    },

    async uploadCWItemPhoto(idx, ev) {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file || !cwCatalog[idx]) return;
      const item = cwCatalog[idx];
      B().showToast(`Uploading photo for "${item.name}"...`);
      try {
        const url = await B().uploadPhotoToCloudinary(file, 'products', 850);
        item.imageUrl = url;
        api.renderClientWebCatalog();
        await B().dbSave('products', { imageUrl: url }, item.id);
        B().showToast(`Photo updated for "${item.name}"!`);
      } catch (e) {
        B().showToast(e.message || 'Upload failed', 'error');
      }
    },

    async bulkCWVisibility(mode) {
      for (const it of cwCatalog) {
        const next = mode === 'all' ? true : mode === 'none' ? false : it.stock > 0;
        if (it.showOnline !== next) {
          it.showOnline = next;
          await B().dbSave('products', { showOnline: next }, it.id);
        }
      }
      api.renderClientWebCatalog();
      B().showToast('Visibility updated — tap Save & Publish to apply!');
    },

    async saveClientWebpage() {
      const slug = getVault()?.storeSlug || clientStoreDoc?.slug;
      if (!slug || !clientStoreDoc) return;
      const btn = document.getElementById('v5cw-save-btn');
      if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Publishing...'; }

      try {
        const themeKey = document.getElementById('v5cw-theme').value || 'daraz-orange';
        const th = CLIENT_STORE_THEMES[themeKey] || CLIENT_STORE_THEMES['daraz-orange'];
        const accentColor = document.getElementById('v5cw-accent').value || th.accent;
        const autoSyncStock = document.getElementById('v5cw-autosync').checked;
        const autoSyncNewItems = document.getElementById('v5cw-autonew').checked;

        const publicProducts = cwCatalog.filter(x => x.showOnline).map(x => ({
          id: x.id,
          name: x.name,
          sku: x.sku,
          category: x.category,
          price: x.price,
          comparePrice: Number(x.comparePrice || 0),
          description: String(x.description || '').slice(0, 220),
          isFeatured: Boolean(x.isFeatured),
          inStock: x.stock > 0,
          stockQty: x.stock,
          imageUrl: x.imageUrl || ''
        }));

        const now = Date.now();
        // Keep slug, shopId, workspaceId immutable so Firestore security rule passes 100%
        await getDb().collection('public_stores').doc(slug).update({
          enabled: document.getElementById('v5cw-enabled').checked,
          theme: themeKey,
          themeColors: { bg: th.bg, card: th.card, text: th.text, accent: accentColor },
          accentColor,
          shopName: document.getElementById('v5cw-title').value.trim() || clientStoreDoc.shopName,
          promoBadge: document.getElementById('v5cw-promo-badge').value.trim(),
          heroBannerUrl: document.getElementById('v5cw-hero').value.trim(),
          logoUrl: document.getElementById('v5cw-logo').value.trim(),
          tagline: document.getElementById('v5cw-tagline').value.trim(),
          announcement: document.getElementById('v5cw-notice').value.trim(),
          city: document.getElementById('v5cw-city').value.trim(),
          hours: document.getElementById('v5cw-hours').value.trim(),
          address: document.getElementById('v5cw-addr').value.trim(),
          googleMapsUrl: document.getElementById('v5cw-maps').value.trim(),
          aboutText: (document.getElementById('v5cw-about')?.value || '').trim(),
          warrantyPolicy: (document.getElementById('v5cw-warranty')?.value || '').trim(),
          showInstallmentHint: Boolean(document.getElementById('v5cw-inst-hint')?.checked),
          whatsapp: document.getElementById('v5cw-wa').value.trim(),
          deliveryFee: Math.max(0, Number(document.getElementById('v5cw-delfee').value || 0)),
          freeDeliveryOver: Math.max(0, Number(document.getElementById('v5cw-freedel').value || 0)),
          allowCOD: document.getElementById('v5cw-cod').checked,
          allowPickup: document.getElementById('v5cw-pickup').checked,
          showBankDetails: document.getElementById('v5cw-showbank').checked,
          bankDetails: {
            bankName: document.getElementById('v5cw-bname').value.trim(),
            branch: document.getElementById('v5cw-bbranch').value.trim(),
            accountName: document.getElementById('v5cw-bholder').value.trim(),
            accountNumber: document.getElementById('v5cw-bacc').value.trim(),
            note: document.getElementById('v5cw-bnote').value.trim()
          },
          autoSyncStock,
          autoSyncNewItems,
          products: publicProducts,
          updatedAt: now,
          lastStockSyncAt: now
        });

        B().showToast(`🚀 Webpage updated LIVE with ${publicProducts.length} items!`);
        B().closeModal('modal-v5-client-web');
      } catch (e) {
        B().showToast('Publish failed (Publish Firestore Rules v6 in Firebase!): ' + (e.message || e.code), 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-rocket mr-1"></i> Save &amp; Publish Changes to Live Webpage'; }
      }
    }
  };

  window.AurexClientV5 = api;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(() => api.init(), 150));
  } else {
    setTimeout(() => api.init(), 150);
  }
})();
