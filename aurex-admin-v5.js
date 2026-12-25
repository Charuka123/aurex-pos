/* ============================================================================
   AUREX SUPER ADMIN v5.0 — ADMIN-FIRST ENTERPRISE CONTROL PLUGIN
   Plug-and-play module for aurex_super_admin_v4.html
   1) No-Code Shop Studio (All Features ON/OFF + Client Lockdowns + Remote Setup)
   2) Custom Username/Password & Strict RBAC Manager (aurex_users/{username})
   3) 1-Shop = 1-Webpage Builder & Designer (public_stores/{slug})
   4) Dual Financial & Budget Tax / Audit Report Engine (Real + Budget Calibrated)
   ============================================================================ */
(function () {
  'use strict';

  const B = () => window.AurexAdminBridge;
  const getDb = () => B().getDb();
  const getState = () => B().getState();

  const V5_FIRESTORE_RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isSuperAdmin() {
      return request.auth != null
        && request.auth.token.firebase.sign_in_provider == 'password';
    }
    function isSignedIn() {
      return request.auth != null;
    }

    // 1. Shop Licenses, Plans, Feature Flags, Client Lockdowns & Device Vault
    match /aurex_vault/{shopId} {
      allow get: if isSignedIn();
      allow list, create, delete: if isSuperAdmin();
      allow update: if isSuperAdmin() || (
        isSignedIn() &&
        resource.data.status in ['active', 'trial'] &&
        request.resource.data.diff(resource.data).affectedKeys().hasOnly(['boundDevices', 'lastActiveAt'])
      );
    }

    // 2. Custom Staff / Cashier / Owner Accounts (Created & Controlled ONLY by Super Admin)
    match /aurex_users/{username} {
      allow get: if isSignedIn();
      allow list, create, delete: if isSuperAdmin();
      allow update: if isSignedIn() && (
        isSuperAdmin() || (
          resource.data.active == true &&
          request.resource.data.diff(resource.data).affectedKeys().hasOnly(['boundDeviceId', 'lastLoginAt'])
        )
      );
    }

    // 3. Public Isolated Shop Webpages (1 Shop = 1 Slug, Zero CostPrice / Sensitive Data)
    // Super Admin creates/deletes/assigns slugs; active shop POS can self-manage & auto-sync its OWN webpage!
    match /public_stores/{slug} {
      allow read: if true;
      allow create, delete: if isSuperAdmin();
      allow update: if isSuperAdmin() || (
        isSignedIn() &&
        request.resource.data.shopId == resource.data.shopId &&
        request.resource.data.workspaceId == resource.data.workspaceId &&
        request.resource.data.slug == resource.data.slug &&
        (
          resource.data.shopId == 'LAKMAL-MAIN' ||
          resource.data.workspaceId == 'lakmal_booshop_main' || (
            exists(/databases/$(database)/documents/aurex_vault/$(resource.data.shopId)) &&
            get(/databases/$(database)/documents/aurex_vault/$(resource.data.shopId)).data.status in ['active', 'trial']
          )
        )
      );
    }

    // 4. Public Live Order Status Tracker (NO personal data — only orderNo, status, shopNote)
    match /public_order_status/{orderNo} {
      allow read: if true;
      allow create: if request.resource.data.status == 'pending'
        && request.resource.data.orderNo is string
        && request.resource.data.slug is string;
      allow update, delete: if isSignedIn();
    }

    // 5. Global System Config (Bank Details, Broadcasts, AI, Storefront & Cloudinary)
    match /aurex_system/{docId} {
      allow read: if isSignedIn();
      allow write: if isSuperAdmin();
    }

    // 6. Super Admin SaaS Revenue & Agent Commission Ledger (Strictly Super Admin)
    match /aurex_payments/{payId} {
      allow read, write: if isSuperAdmin();
    }

    // 7. Client Renewal Slip Requests
    match /aurex_renewal_requests/{reqId} {
      allow create: if isSignedIn();
      allow read, update, delete: if isSuperAdmin();
    }

    // 8. Public Online Orders submitted from a Shop's Webpage into its Isolated Workspace
    match /workspaces/{shopId}/onlineOrders/{orderId} {
      allow create: if request.resource.data.status == 'pending'
        && request.resource.data.customerName is string
        && request.resource.data.customerPhone is string
        && request.resource.data.items is list
        && request.resource.data.items.size() > 0
        && request.resource.data.items.size() <= 50
        && request.resource.data.total is number;
      allow read, update, delete: if isSuperAdmin() || (
        isSignedIn() && (
          shopId == 'lakmal_booshop_main' || (
            exists(/databases/$(database)/documents/aurex_vault/$(shopId)) &&
            get(/databases/$(database)/documents/aurex_vault/$(shopId)).data.status in ['active', 'trial']
          )
        )
      );
    }

    // 9. Client Shop Workspaces (Active/Trial Shops + Legacy Lakmal Bookshop + Super Admin)
    match /workspaces/{shopId}/{document=**} {
      allow read, write: if isSuperAdmin() || (
        isSignedIn() && (
          shopId == 'lakmal_booshop_main' || (
            exists(/databases/$(database)/documents/aurex_vault/$(shopId)) &&
            get(/databases/$(database)/documents/aurex_vault/$(shopId)).data.status in ['active', 'trial']
          )
        )
      );
    }
  }
}
`;

  const V5_FEATURES = [
    { key: 'pos', label: 'POS Billing Register', desc: 'Main sales counter & cart screen', icon: 'fa-cash-register text-goldBright' },
    { key: 'customers', label: 'Clients & Credit Ledger', desc: 'Hide completely if shop has no credit/loan accounts', icon: 'fa-users text-blue-400' },
    { key: 'stock', label: 'Stock & Inventory Tab', desc: 'Product list, restock & cost tracking', icon: 'fa-boxes-stacked text-emeraldAcc' },
    { key: 'bills', label: 'Bills History Tab', desc: 'Past receipts history screen', icon: 'fa-receipt text-gold' },
    { key: 'bizLoans', label: 'Business Loans & Leasing', desc: 'Hide completely if shop does not want Loan Tracker visible', icon: 'fa-landmark text-amberAcc' },
    { key: 'reports', label: 'Accounts & Financial Reports', desc: 'P&L dashboard, charts & expense ledger', icon: 'fa-chart-pie text-emeraldAcc' },
    { key: 'invoices', label: 'A4 Invoices & Quotations', desc: 'Formal A4 PDF invoices & quotes module', icon: 'fa-file-invoice-dollar text-gold' },
    { key: 'quickServices', label: 'Quick Services Bar', desc: '1-tap counter services (Photocopy, Delivery, Repair)', icon: 'fa-bolt text-goldBright' },
    { key: 'ai', label: 'Aurex Gemini AI Studio', desc: 'AI chat, bill vision scanner, stock doctor & voice', icon: 'fa-wand-magic-sparkles text-purple-300' },
    { key: 'onlineStore', label: 'Online Webpage Orders Inbox', desc: 'Receive live orders from the shop webpage inside POS', icon: 'fa-globe text-emeraldAcc' },
    { key: 'whatsappShare', label: 'WhatsApp Bills & Reminders', desc: 'Send receipts & reminders via WhatsApp', icon: 'fa-brands fa-whatsapp text-emeraldAcc' },
    { key: 'printing', label: 'Thermal & Direct Printing', desc: 'RawBT 58mm/80mm Bluetooth & PC/USB print', icon: 'fa-print text-blue-400' },
    { key: 'backups', label: 'Client JSON Backup / Restore', desc: 'Keep OFF so only Admin controls backups & data exports', icon: 'fa-download text-crimsonAcc' }
  ];

  const V5_CLIENT_LOCKS = [
    { key: 'lockShopDetails', label: 'Lock Shop Details & Branding', desc: 'Client cannot edit Shop Name, Phone, Address, Footer or Printer', defaultVal: true },
    { key: 'lockQuickServices', label: 'Lock Quick Services Editing', desc: 'Client cannot add/edit/delete Quick Service buttons', defaultVal: true },
    { key: 'lockBillActions', label: 'Lock Bill Correct / Void / Delete', desc: 'Hides manager bill edit/void/delete on POS — Admin Service Desk only', defaultVal: true },
    { key: 'lockBackups', label: 'Hide Backups, Sample Data & Clear All', desc: 'Removes all backup/restore/wipe controls from client POS', defaultVal: true },
    { key: 'lockSecuritySettings', label: 'Lock Manager Security & Audit UI', desc: 'Hides Manager PIN & rules editor from client Settings', defaultVal: true },
    { key: 'lockWebManager', label: 'Lock Client Webpage Self-Manager', desc: 'Keep OFF so shop owners can manage their own webpage & sync stock from POS', defaultVal: false },
    { key: 'allowLegacyPinLogin', label: 'Allow Legacy Shop ID + PIN Login', desc: 'Turn OFF once Custom Username/Password accounts are issued', defaultVal: true }
  ];

  const ROLE_PRESETS = {
    cashier_strict: {
      label: 'Cashier — Billing ONLY (Hides Everything Else)',
      perms: {
        tabPOS: true, tabClients: false, tabStock: false, tabBills: false,
        tabLoans: false, tabReports: false, tabInvoices: false, onlineOrders: false, manageWebpage: false,
        useAI: false, seeCostPrice: false, seeProfit: false, giveDiscount: false,
        allowCreditSale: false, onlyOwnTodayBills: true, editVoidBill: false,
        printReceipt: true, whatsappShare: true, openSettings: false
      }
    },
    cashier_bills: {
      label: 'Cashier + Own Today Bills',
      perms: {
        tabPOS: true, tabClients: false, tabStock: false, tabBills: true,
        tabLoans: false, tabReports: false, tabInvoices: false, onlineOrders: true, manageWebpage: false,
        useAI: false, seeCostPrice: false, seeProfit: false, giveDiscount: false,
        allowCreditSale: false, onlyOwnTodayBills: true, editVoidBill: false,
        printReceipt: true, whatsappShare: true, openSettings: false
      }
    },
    stock_clerk: {
      label: 'Stock Keeper (Stock Tab Only)',
      perms: {
        tabPOS: false, tabClients: false, tabStock: true, tabBills: false,
        tabLoans: false, tabReports: false, tabInvoices: false, onlineOrders: false, manageWebpage: false,
        useAI: false, seeCostPrice: false, seeProfit: false, giveDiscount: false,
        allowCreditSale: false, onlyOwnTodayBills: true, editVoidBill: false,
        printReceipt: false, whatsappShare: false, openSettings: false
      }
    },
    shop_manager: {
      label: 'Shop Manager (Operations — No Reports/Loans)',
      perms: {
        tabPOS: true, tabClients: true, tabStock: true, tabBills: true,
        tabLoans: false, tabReports: false, tabInvoices: true, onlineOrders: true, manageWebpage: true,
        useAI: true, seeCostPrice: true, seeProfit: false, giveDiscount: true,
        allowCreditSale: true, onlyOwnTodayBills: false, editVoidBill: false,
        printReceipt: true, whatsappShare: true, openSettings: true
      }
    },
    shop_owner: {
      label: 'Shop Owner (All Shop-Enabled Features)',
      perms: {
        tabPOS: true, tabClients: true, tabStock: true, tabBills: true,
        tabLoans: true, tabReports: true, tabInvoices: true, onlineOrders: true, manageWebpage: true,
        useAI: true, seeCostPrice: true, seeProfit: true, giveDiscount: true,
        allowCreditSale: true, onlyOwnTodayBills: false, editVoidBill: false,
        printReceipt: true, whatsappShare: true, openSettings: true
      }
    }
  };

  const PERM_META = [
    { key: 'tabPOS', label: 'POS Billing Screen', group: 'Visible Screens' },
    { key: 'tabClients', label: 'Clients & Credit Tab', group: 'Visible Screens' },
    { key: 'tabStock', label: 'Stock Inventory Tab', group: 'Visible Screens' },
    { key: 'tabBills', label: 'Bills History Tab', group: 'Visible Screens' },
    { key: 'tabLoans', label: 'Business Loans Tab', group: 'Visible Screens' },
    { key: 'tabReports', label: 'Accounts & Reports Tab', group: 'Visible Screens' },
    { key: 'tabInvoices', label: 'A4 Invoices & Quotes', group: 'Visible Screens' },
    { key: 'onlineOrders', label: 'Online Orders Inbox', group: 'Visible Screens' },
    { key: 'manageWebpage', label: 'Manage Shop Webpage & Sync Stock', group: 'Visible Screens' },
    { key: 'giveDiscount', label: 'Allow Giving Discounts', group: 'Action & Privacy Controls' },
    { key: 'allowCreditSale', label: 'Allow Credit / Partial Sales', group: 'Action & Privacy Controls' },
    { key: 'onlyOwnTodayBills', label: 'Restrict Bills to Own Today Only', group: 'Action & Privacy Controls' },
    { key: 'seeCostPrice', label: 'Can View Cost Prices', group: 'Action & Privacy Controls' },
    { key: 'seeProfit', label: 'Can View Profit & Margins', group: 'Action & Privacy Controls' },
    { key: 'editVoidBill', label: 'Can Correct / Void Bills', group: 'Action & Privacy Controls' },
    { key: 'useAI', label: 'Can Use Gemini AI & Voice', group: 'Action & Privacy Controls' },
    { key: 'printReceipt', label: 'Can Print Receipts', group: 'Action & Privacy Controls' },
    { key: 'whatsappShare', label: 'Can Share on WhatsApp', group: 'Action & Privacy Controls' },
    { key: 'openSettings', label: 'Can Open Shop Settings', group: 'Action & Privacy Controls' }
  ];

  const STORE_THEMES = {
    'baloon-light': { name: 'Baloon Modern Light (Pro E-Commerce + Dark Toggle)', bg: '#f6f7f9', card: '#ffffff', text: '#111827', accent: '#2563eb' },
    'baloon-dark': { name: 'Baloon Modern Dark (Pro Dark + Light Toggle)', bg: '#0b0e14', card: '#131822', text: '#f3f4f6', accent: '#3b82f6' },
    'daraz-orange': { name: 'Daraz Marketplace (Crisp White & Orange)', bg: '#f4f4f6', card: '#ffffff', text: '#111827', accent: '#f85606' },
    'ali-red': { name: 'AliExpress Deals (Crisp White & Express Red)', bg: '#f5f5f7', card: '#ffffff', text: '#111827', accent: '#ff4747' },
    'obsidian-gold': { name: 'Obsidian Gold (Luxury Dark)', bg: '#0b0e14', card: '#131822', text: '#f3f4f6', accent: '#f5b942' },
    'clean-white': { name: 'Clean White (Modern Minimal)', bg: '#f8fafc', card: '#ffffff', text: '#0f172a', accent: '#d97706' },
    'emerald-fresh': { name: 'Emerald Fresh (Grocery / Pharmacy)', bg: '#f0fdf4', card: '#ffffff', text: '#064e3b', accent: '#059669' },
    'royal-blue': { name: 'Royal Tech (Mobile / Electronics)', bg: '#0f172a', card: '#1e293b', text: '#f8fafc', accent: '#38bdf8' },
    'crimson-auto': { name: 'Crimson Auto (Hardware / Motors)', bg: '#111111', card: '#1c1917', text: '#fafaf9', accent: '#ef4444' },
    'rose-boutique': { name: 'Rose Boutique (Fashion / Salon)', bg: '#fff1f2', card: '#ffffff', text: '#4c0519', accent: '#e11d48' }
  };

  let activeShopId = null;
  let studioServices = [];
  let shopUsersCache = [];
  let webCatalogItems = [];
  let reportCache = { bills: [], transactions: [], shop: null, budgetResult: null };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function slugify(str) {
    return String(str || '').toLowerCase().trim()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  }

  function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function formatWA(phone) {
    let clean = String(phone || '').replace(/\D/g, '');
    if (clean.startsWith('0')) clean = '94' + clean.slice(1);
    return clean;
  }

  function getShop(shopId) {
    return (getState().shops || []).find(s => s.id === shopId);
  }

  function compressPhotoBlob(file, maxDim = 900, quality = 0.84) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read photo file'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Invalid image file'));
        img.onload = () => {
          let w = img.width, h = img.height;
          if (w > maxDim || h > maxDim) {
            const r = Math.min(maxDim / w, maxDim / h);
            w = Math.round(w * r);
            h = Math.round(h * r);
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob(blob => {
            if (blob) resolve(blob);
            else reject(new Error('Image compression failed'));
          }, 'image/jpeg', quality);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function uploadToCloudinaryAdmin(file, subFolder, maxDim = 900) {
    const sys = getState().sys || {};
    const cloudName = String(sys.cloudinaryCloudName || document.getElementById('sys-cld-name')?.value || '').trim();
    const preset = String(sys.cloudinaryUploadPreset || document.getElementById('sys-cld-preset')?.value || '').trim();
    const rootFolder = String(sys.cloudinaryFolder || 'aurex_pos').trim() || 'aurex_pos';
    if (!cloudName || !preset) {
      throw new Error('Set Cloudinary Cloud Name & Unsigned Upload Preset in Admin → Bank & Sys tab first!');
    }
    const blob = await compressPhotoBlob(file, maxDim, 0.84);
    const fd = new FormData();
    fd.append('file', blob, 'photo.jpg');
    fd.append('upload_preset', preset);
    fd.append('folder', `${rootFolder}/${activeShopId || 'general'}/${subFolder || 'products'}`);
    const res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, {
      method: 'POST',
      body: fd
    });
    const data = await res.json();
    if (!res.ok || !data.secure_url) {
      throw new Error(data?.error?.message || `Cloudinary upload failed (HTTP ${res.status})`);
    }
    return data.secure_url.replace('/image/upload/', '/image/upload/f_auto,q_auto/');
  }

  async function hashPin(str) {
    if (typeof window.sha256Hex === 'function') return window.sha256Hex(str);
    const buf = new TextEncoder().encode(String(str || ''));
    const hashBuf = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  // ==================== INJECT V5 UI INTO SUPER ADMIN ====================
  function injectAdminV5UI() {
    // 1. Patch Rules Modal to show Production Rules v5
    window.openRulesModal = () => {
      const el = document.getElementById('firestore-rules-code');
      if (el) el.textContent = V5_FIRESTORE_RULES;
      B().openModal('modal-rules');
    };
    window.copySecurityRules = async () => {
      await navigator.clipboard.writeText(V5_FIRESTORE_RULES);
      B().showToast('Firestore Rules v5 (RBAC + Public Stores) copied!');
    };

    // 2. Inject Storefront Worker URL into Tab 5 Settings
    const aiCard = document.querySelector('#atab-settings .border-purple-400\\/40');
    if (aiCard && !document.getElementById('sys-store-worker-card')) {
      const card = document.createElement('div');
      card.id = 'sys-store-worker-card';
      card.className = 'bg-gradient-to-br from-card to-[#0f1f1a] border border-emeraldAcc/40 rounded-2xl p-4 space-y-3';
      card.innerHTML = `
        <div>
          <h3 class="text-sm font-extrabold text-emeraldAcc flex items-center gap-2">
            <i class="fa-solid fa-globe"></i> Public Storefront Engine URL (v5.0 — Rs. 0 Google SEO)
          </h3>
          <p class="text-[11px] text-gray-400 mt-0.5">
            Deploy <b class="font-mono text-gray-200">aurex-cloud-worker.js</b> once on Cloudflare Workers (Free) and paste the base URL here. Every shop webpage gets its own isolated URL: <code class="text-goldBright">/shop/{slug}</code>.
          </p>
        </div>
        <div class="flex gap-2">
          <input id="sys-store-url" type="url" placeholder="https://aurex-pos.charukasithum999.workers.dev"
            class="flex-1 bg-obsidian border border-borderDark rounded-xl px-3 py-2.5 text-xs font-mono text-goldBright focus:outline-none focus:border-gold" />
          <button type="button" onclick="AurexAdminV5.saveStoreWorkerUrl()" class="px-4 py-2.5 rounded-xl bg-emeraldAcc text-obsidian font-extrabold text-xs shrink-0 active:scale-95 transition">Save URL</button>
        </div>
      `;
      aiCard.parentElement.insertBefore(card, aiCard.nextSibling);
    }

    // Populate Store Worker URL whenever sys updates
    const origSwitch = window.switchAdminTab;
    if (typeof origSwitch === 'function' && !window._v5SwitchWrapped) {
      window._v5SwitchWrapped = true;
      window.switchAdminTab = function (tab) {
        origSwitch.apply(this, arguments);
        if (tab === 'settings') {
          const inp = document.getElementById('sys-store-url');
          if (inp) inp.value = getState().sys?.storeWorkerUrl || 'https://aurex-pos.charukasithum999.workers.dev';
        }
      };
    }

    // 3. Inject v5 Control Bar onto every Shop Card inside #shops-grid
    const grid = document.getElementById('shops-grid');
    if (grid && !window._v5GridObserver) {
      const enhanceCards = () => {
        grid.querySelectorAll('button[onclick^="openFeaturesModal("]').forEach(featBtn => {
          const m = featBtn.getAttribute('onclick')?.match(/openFeaturesModal\('([^']+)'\)/);
          if (!m) return;
          const shopId = m[1];
          const card = featBtn.closest('.bg-card');
          if (!card || card.querySelector('.v5-shop-bar')) return;

          const s = getShop(shopId);
          const hasWeb = Boolean(s?.storeEnabled && s?.storeSlug);
          const bar = document.createElement('div');
          bar.className = 'v5-shop-bar grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-2 mt-1 border-t border-gold/25';
          bar.innerHTML = `
            <button type="button" onclick="AurexAdminV5.openShopStudioModal('${esc(shopId)}')" class="py-2 px-1.5 rounded-xl bg-gold/15 border border-gold/40 text-goldBright font-extrabold text-[10px] flex items-center justify-center gap-1 active:scale-95 transition">
              <i class="fa-solid fa-wand-magic-sparkles"></i> Shop Studio
            </button>
            <button type="button" onclick="AurexAdminV5.openUsersModal('${esc(shopId)}')" class="py-2 px-1.5 rounded-xl bg-blue-500/15 border border-blue-400/40 text-blue-300 font-extrabold text-[10px] flex items-center justify-center gap-1 active:scale-95 transition">
              <i class="fa-solid fa-user-lock"></i> Users/RBAC
            </button>
            <button type="button" onclick="AurexAdminV5.openWebpageModal('${esc(shopId)}')" class="py-2 px-1.5 rounded-xl ${hasWeb ? 'bg-emeraldAcc/20 border-emeraldAcc/50 text-emeraldAcc' : 'bg-obsidian border-borderDark text-gray-300'} border font-extrabold text-[10px] flex items-center justify-center gap-1 active:scale-95 transition">
              <i class="fa-solid fa-globe"></i> ${hasWeb ? 'Web LIVE' : 'Webpage'}
            </button>
            <button type="button" onclick="AurexAdminV5.openReportsModal('${esc(shopId)}')" class="py-2 px-1.5 rounded-xl bg-amberAcc/15 border border-amberAcc/40 text-amberAcc font-extrabold text-[10px] flex items-center justify-center gap-1 active:scale-95 transition">
              <i class="fa-solid fa-file-invoice"></i> Tax/Real Rpt
            </button>
          `;
          card.appendChild(bar);
        });
      };

      window._v5GridObserver = new MutationObserver(() => enhanceCards());
      window._v5GridObserver.observe(grid, { childList: true, subtree: false });
      enhanceCards();
    }

    // 4. Inject All 4 v5 Enterprise Modals + A4 Print Container
    if (document.getElementById('v5-admin-modals')) return;
    const printDiv = document.createElement('div');
    printDiv.id = 'v5-print-area';
    printDiv.className = 'hidden';
    document.body.appendChild(printDiv);

    const style = document.createElement('style');
    style.textContent = `@media print {
      body { background: #fff !important; color: #111 !important; }
      #admin-shell, #admin-login-screen, #v5-admin-modals, .fixed { display: none !important; }
      #v5-print-area { display: block !important; padding: 14px; font-family: Inter, Arial, sans-serif; color: #111827; }
    }`;
    document.head.appendChild(style);

    const modals = document.createElement('div');
    modals.id = 'v5-admin-modals';
    modals.innerHTML = `
      <!-- MODAL A: NO-CODE SHOP STUDIO (FEATURES + LOCKDOWN + REMOTE BRANDING) -->
      <div id="modal-v5-studio" class="fixed inset-0 z-[60] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
        <div class="bg-card border-t sm:border border-gold/40 rounded-t-3xl sm:rounded-3xl w-full max-w-xl h-[92vh] sm:h-[88vh] flex flex-col overflow-hidden">
          <div class="p-4 border-b border-borderDark flex items-center justify-between bg-obsidian/80">
            <div>
              <h3 class="text-sm font-extrabold text-white flex items-center gap-2"><i class="fa-solid fa-wand-magic-sparkles text-gold"></i> No-Code Shop Control Studio</h3>
              <p id="v5s-sub" class="text-[10.5px] text-goldBright font-mono mt-0.5">-</p>
            </div>
            <button type="button" onclick="B_close('modal-v5-studio')" class="w-8 h-8 rounded-full bg-card text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
          </div>
          <div class="px-3 py-2 bg-obsidian border-b border-borderDark flex gap-1.5 overflow-x-auto no-scrollbar">
            <button type="button" id="v5stab-feat" onclick="AurexAdminV5.setStudioTab('feat')" class="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0">Features ON/OFF</button>
            <button type="button" id="v5stab-lock" onclick="AurexAdminV5.setStudioTab('lock')" class="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0">Client Lockdowns</button>
            <button type="button" id="v5stab-brand" onclick="AurexAdminV5.setStudioTab('brand')" class="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0">Remote Config & Services</button>
          </div>

          <div class="p-4 overflow-y-auto flex-1 space-y-3 text-xs">
            <!-- PANE 1: FEATURES -->
            <div id="v5spane-feat" class="space-y-2.5">
              <div class="grid grid-cols-3 gap-1.5">
                <button type="button" onclick="AurexAdminV5.applyStudioPreset('pos_only')" class="py-1.5 px-2 rounded-xl bg-obsidian border border-borderDark text-gray-300 font-bold text-[10px]">POS + Bills Only</button>
                <button type="button" onclick="AurexAdminV5.applyStudioPreset('retail_clean')" class="py-1.5 px-2 rounded-xl bg-obsidian border border-borderDark text-emeraldAcc font-bold text-[10px]">Retail (No Loans)</button>
                <button type="button" onclick="AurexAdminV5.applyStudioPreset('enterprise')" class="py-1.5 px-2 rounded-xl bg-gold/15 border border-gold/40 text-goldBright font-bold text-[10px]">Full Enterprise</button>
              </div>
              <div id="v5s-feat-list" class="space-y-2"></div>
            </div>

            <!-- PANE 2: CLIENT LOCKDOWNS -->
            <div id="v5spane-lock" class="hidden space-y-2.5">
              <div class="bg-gold/10 border border-gold/30 rounded-xl p-2.5 text-[11px] text-goldBright">
                <b>Admin-First Mode:</b> Keep locks ON so customers cannot alter branding, wipe backups, or delete bills without contacting you for service.
              </div>
              <div id="v5s-lock-list" class="space-y-2"></div>
            </div>

            <!-- PANE 3: REMOTE BRANDING & QUICK SERVICES -->
            <div id="v5spane-brand" class="hidden space-y-3">
              <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
                <p class="text-[10px] font-extrabold uppercase text-gold">Remote Shop POS Settings (No Code Change Needed)</p>
                <div class="grid grid-cols-2 gap-2">
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">Display Shop Name</label>
                    <input id="v5b-name" type="text" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                  </div>
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">Shop Phone</label>
                    <input id="v5b-phone" type="text" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                  </div>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Shop Address</label>
                  <input id="v5b-address" type="text" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                </div>
                <div class="grid grid-cols-3 gap-2">
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">Printer Width</label>
                    <select id="v5b-printer" class="w-full bg-card border border-borderDark rounded-xl px-2 py-2 text-xs text-white">
                      <option value="58mm">58mm Mini</option>
                      <option value="80mm">80mm Counter</option>
                    </select>
                  </div>
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">Bill Prefix</label>
                    <input id="v5b-prefix" type="text" maxlength="5" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs font-mono uppercase text-goldBright" />
                  </div>
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">UI Accent Theme</label>
                    <select id="v5b-accent" class="w-full bg-card border border-borderDark rounded-xl px-2 py-2 text-xs text-white">
                      <option value="">Default Gold</option>
                      <option value="emerald">Emerald Green</option>
                      <option value="blue">Royal Blue</option>
                      <option value="purple">Violet Pro</option>
                      <option value="rose">Rose Red</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Receipt Footer Text</label>
                  <input id="v5b-footer" type="text" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                </div>
              </div>

              <!-- Remote Quick Services Editor -->
              <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
                <p class="text-[10px] font-extrabold uppercase text-gold">Remote Quick Services Manager</p>
                <div id="v5b-services-list" class="space-y-1.5"></div>
                <div class="grid grid-cols-12 gap-1.5 pt-1">
                  <input id="v5b-new-svc-name" type="text" placeholder="Service Name" class="col-span-6 bg-card border border-borderDark rounded-lg px-2 py-1.5 text-xs text-white" />
                  <input id="v5b-new-svc-price" type="number" placeholder="Price" class="col-span-3 bg-card border border-borderDark rounded-lg px-2 py-1.5 text-xs text-goldBright" />
                  <button type="button" onclick="AurexAdminV5.addStudioService()" class="col-span-3 rounded-lg bg-gold/20 border border-gold/40 text-goldBright font-bold text-xs">+ Add</button>
                </div>
              </div>
            </div>
          </div>

          <div class="p-3.5 border-t border-borderDark">
            <button type="button" onclick="AurexAdminV5.saveShopStudio()" class="w-full py-3 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shadow-lg active:scale-95 transition">
              <i class="fa-solid fa-cloud-arrow-up mr-1"></i> Push All Changes LIVE to Shop POS
            </button>
          </div>
        </div>
      </div>

      <!-- MODAL B: CUSTOM USERS & STRICT RBAC MANAGER -->
      <div id="modal-v5-users" class="fixed inset-0 z-[60] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
        <div class="bg-card border-t sm:border border-blue-400/40 rounded-t-3xl sm:rounded-3xl w-full max-w-xl h-[92vh] sm:h-[88vh] flex flex-col overflow-hidden">
          <div class="p-4 border-b border-borderDark flex items-center justify-between bg-obsidian/80">
            <div>
              <h3 class="text-sm font-extrabold text-white flex items-center gap-2"><i class="fa-solid fa-user-lock text-blue-400"></i> Custom Users &amp; Role Permissions</h3>
              <p id="v5u-sub" class="text-[10.5px] text-goldBright font-mono mt-0.5">-</p>
            </div>
            <button type="button" onclick="B_close('modal-v5-users')" class="w-8 h-8 rounded-full bg-card text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
          </div>

          <div class="p-4 overflow-y-auto flex-1 space-y-4 text-xs">
            <!-- Existing Users List -->
            <div class="space-y-2">
              <div class="flex items-center justify-between">
                <span class="text-[10.5px] font-extrabold uppercase text-gray-400">Issued User Accounts (<span id="v5u-count">0</span>)</span>
                <button type="button" onclick="AurexAdminV5.resetUserForm()" class="text-[11px] font-bold text-goldBright hover:underline">+ New User Form</button>
              </div>
              <div id="v5u-list" class="space-y-2"></div>
            </div>

            <!-- Create / Edit User Form -->
            <div class="bg-obsidian border border-blue-400/30 rounded-2xl p-3.5 space-y-3">
              <div class="flex items-center justify-between">
                <h4 id="v5u-form-title" class="text-xs font-extrabold text-blue-300"><i class="fa-solid fa-user-plus mr-1"></i> Create Custom User Account</h4>
                <span id="v5u-edit-badge" class="hidden text-[10px] px-2 py-0.5 rounded bg-gold/20 text-goldBright font-bold">Editing</span>
              </div>
              <input type="hidden" id="v5u-mode" value="create" />

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Custom Username * (unique)</label>
                  <input id="v5u-username" type="text" placeholder="e.g. lakmal_cashier1" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs font-mono font-bold text-goldBright lowercase" />
                </div>
                <div>
                  <label id="v5u-pw-lbl" class="text-[10px] text-gray-400 block mb-1">Password * (min 4)</label>
                  <input id="v5u-password" type="text" placeholder="e.g. 4589 or Kasun@1" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs font-mono font-bold text-white" />
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Staff Display Name *</label>
                  <input id="v5u-display" type="text" placeholder="e.g. Kasun (Counter 1)" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Quick Role Preset</label>
                  <select id="v5u-role" onchange="AurexAdminV5.applyRolePreset(this.value)" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-goldBright">
                    <option value="cashier_strict">Cashier — Billing ONLY</option>
                    <option value="cashier_bills">Cashier + Own Today Bills</option>
                    <option value="stock_clerk">Stock Keeper Only</option>
                    <option value="shop_manager">Shop Manager</option>
                    <option value="shop_owner">Shop Owner (Full Shop)</option>
                  </select>
                </div>
              </div>

              <label class="flex items-center justify-between bg-card border border-borderDark rounded-xl px-3 py-2 cursor-pointer">
                <span class="text-[11px] font-bold text-white">Lock User to Single Device (1 Phone Only)</span>
                <input id="v5u-single-dev" type="checkbox" class="accent-gold w-4 h-4" />
              </label>

              <!-- Granular Permissions Matrix -->
              <div class="space-y-2 pt-1">
                <p class="text-[10px] font-extrabold uppercase text-gold">Exact Visible Features &amp; Permissions (Unchecked = Completely Invisible)</p>
                <div id="v5u-perms-grid" class="grid grid-cols-1 sm:grid-cols-2 gap-1.5"></div>
              </div>

              <button type="button" onclick="AurexAdminV5.saveUserAccount()" class="w-full py-3 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shadow-lg active:scale-95 transition">
                <i class="fa-solid fa-floppy-disk mr-1"></i> Save Custom User Account
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- MODAL C: 1-SHOP = 1-WEBPAGE BUILDER & DESIGNER -->
      <div id="modal-v5-webpage" class="fixed inset-0 z-[60] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
        <div class="bg-card border-t sm:border border-emeraldAcc/40 rounded-t-3xl sm:rounded-3xl w-full max-w-2xl h-[93vh] sm:h-[90vh] flex flex-col overflow-hidden">
          <div class="p-4 border-b border-borderDark flex items-center justify-between bg-obsidian/80">
            <div>
              <h3 class="text-sm font-extrabold text-white flex items-center gap-2"><i class="fa-solid fa-globe text-emeraldAcc"></i> Shop Webpage Builder (1 Shop = 1 Isolated Page)</h3>
              <p id="v5w-sub" class="text-[10.5px] text-goldBright font-mono mt-0.5">-</p>
            </div>
            <button type="button" onclick="B_close('modal-v5-webpage')" class="w-8 h-8 rounded-full bg-card text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
          </div>

          <div class="px-3 py-2 bg-obsidian border-b border-borderDark flex gap-1.5 overflow-x-auto no-scrollbar">
            <button type="button" id="v5wtab-design" onclick="AurexAdminV5.setWebTab('design')" class="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0">1. Design &amp; SEO</button>
            <button type="button" id="v5wtab-pay" onclick="AurexAdminV5.setWebTab('pay')" class="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0">2. Bank &amp; WhatsApp</button>
            <button type="button" id="v5wtab-catalog" onclick="AurexAdminV5.setWebTab('catalog')" class="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0">3. Products (<span id="v5w-cat-cnt">0</span>)</button>
          </div>

          <div class="p-4 overflow-y-auto flex-1 space-y-3 text-xs">
            <!-- Live URL Preview Strip -->
            <div class="bg-obsidian border border-emeraldAcc/30 rounded-2xl p-3 flex items-center justify-between gap-2 flex-wrap">
              <div class="min-w-0 flex-1">
                <p class="text-[9.5px] uppercase font-bold text-emeraldAcc">Isolated Shop Webpage URL</p>
                <p id="v5w-live-url" class="text-xs font-mono font-bold text-white truncate mt-0.5">-</p>
              </div>
              <div class="flex gap-1.5 shrink-0">
                <button type="button" onclick="AurexAdminV5.copyWebUrl()" class="px-2.5 py-1.5 rounded-lg bg-gold/15 border border-gold/40 text-goldBright font-bold text-[10.5px]"><i class="fa-solid fa-copy mr-1"></i>Copy</button>
                <button type="button" onclick="AurexAdminV5.openWebPreview()" class="px-2.5 py-1.5 rounded-lg bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-bold text-[10.5px]"><i class="fa-solid fa-arrow-up-right-from-square mr-1"></i>Open</button>
                <button type="button" onclick="AurexAdminV5.whatsappWebUrl()" class="px-2.5 py-1.5 rounded-lg bg-emeraldAcc text-obsidian font-extrabold text-[10.5px]"><i class="fa-brands fa-whatsapp mr-1"></i>Send Owner</button>
              </div>
            </div>

            <!-- TAB 1: DESIGN & SEO -->
            <div id="v5wpane-design" class="space-y-3">
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label class="flex items-center justify-between bg-obsidian border border-gold/30 rounded-xl px-3 py-2.5 cursor-pointer">
                  <div>
                    <p class="font-extrabold text-white">Webpage Live Status</p>
                    <p class="text-[10px] text-gray-400">OFF = Hidden from public &amp; Google</p>
                  </div>
                  <input id="v5w-enabled" type="checkbox" class="accent-gold w-5 h-5" />
                </label>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Unique Shop URL Slug * (Locked to 1 Shop)</label>
                  <input id="v5w-slug" type="text" oninput="AurexAdminV5.updateWebUrlPreview()" placeholder="e.g. lakmal-bookshop-horana" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2.5 text-xs font-mono font-bold text-goldBright lowercase" />
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Theme Design Preset</label>
                  <select id="v5w-theme" onchange="AurexAdminV5.onWebThemeChange()" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-white">
                    ${Object.entries(STORE_THEMES).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join('')}
                  </select>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Custom Accent Color</label>
                  <div class="flex gap-1.5">
                    <input id="v5w-accent" type="color" value="#f5b942" oninput="document.getElementById('v5w-accent-hex').value=this.value" class="w-11 h-9 rounded-lg bg-obsidian border border-borderDark cursor-pointer" />
                    <input id="v5w-accent-hex" type="text" value="#f5b942" oninput="document.getElementById('v5w-accent').value=this.value" class="flex-1 bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs font-mono text-white" />
                  </div>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Storefront Title *</label>
                  <input id="v5w-title" type="text" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">City / Town (For Google Local SEO)</label>
                  <input id="v5w-city" type="text" placeholder="e.g. Horana / Ratnapura" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
              </div>

              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Hero Banner Headline / Tagline</label>
                <input id="v5w-tagline" type="text" placeholder="e.g. Quality Stationery &amp; School Supplies — Order Online!" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Top Announcement Ribbon (Optional)</label>
                  <input id="v5w-notice" type="text" placeholder="e.g. Same-day delivery around Horana • COD Available" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Hero Promo Badge (Daraz/Ali Style)</label>
                  <input id="v5w-promo-badge" type="text" placeholder="e.g. 🔥 FLASH SALE • UP TO 20% OFF" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-goldBright font-bold" />
                </div>
              </div>

              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Hero Cover Banner Image (Optional — Wide Banner like Daraz)</label>
                <div class="flex items-center gap-1.5">
                  <input id="v5w-hero-banner" type="url" placeholder="https://... (or click camera to upload wide banner)" class="flex-1 bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                  <label class="px-2.5 py-2 rounded-xl bg-sky-500/20 border border-sky-400/50 text-sky-300 font-bold text-[10.5px] cursor-pointer shrink-0 active:scale-95 transition" title="Upload Hero Cover Banner">
                    <i class="fa-solid fa-camera"></i>
                    <input type="file" accept="image/*" onchange="AurexAdminV5.uploadWebHeroBanner(event)" class="hidden" />
                  </label>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Shop Logo (1-Tap Upload or URL)</label>
                  <div class="flex items-center gap-1.5">
                    <img id="v5w-logo-prev" src="" alt="" class="hidden w-9 h-9 rounded-lg object-cover border border-gold/40 shrink-0 bg-obsidian" />
                    <input id="v5w-logo" type="url" placeholder="https://..." oninput="AurexAdminV5.refreshLogoPreview()" class="flex-1 min-w-0 bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                    <label class="px-2.5 py-2 rounded-xl bg-sky-500/20 border border-sky-400/50 text-sky-300 font-bold text-[10.5px] cursor-pointer shrink-0 active:scale-95 transition" title="Upload Shop Logo to Cloudinary">
                      <i class="fa-solid fa-camera"></i>
                      <input type="file" accept="image/*" onchange="AurexAdminV5.uploadWebLogo(event)" class="hidden" />
                    </label>
                  </div>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Google Maps Link (Optional)</label>
                  <input id="v5w-maps" type="url" placeholder="https://maps.app.goo.gl/..." class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Shop Address</label>
                  <input id="v5w-addr" type="text" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Opening Hours</label>
                  <input id="v5w-hours" type="text" placeholder="Mon-Sat 8:30 AM - 7:30 PM" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
              </div>

              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Google SEO Description</label>
                <textarea id="v5w-seo-desc" rows="2" placeholder="Order online directly from our store..." class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white"></textarea>
              </div>
            </div>

            <!-- TAB 2: BANK, WHATSAPP & DELIVERY -->
            <div id="v5wpane-pay" class="hidden space-y-3">
              <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
                <p class="text-[10px] font-extrabold uppercase text-emeraldAcc">WhatsApp Ordering &amp; Contact</p>
                <div class="grid grid-cols-2 gap-2.5">
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">Order WhatsApp Number *</label>
                    <input id="v5w-wa" type="tel" placeholder="0771234567" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                  </div>
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">Delivery Fee (Rs. / 0 = Free)</label>
                    <input id="v5w-delfee" type="number" min="0" value="350" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-goldBright font-bold" />
                  </div>
                </div>
                <div class="grid grid-cols-2 gap-2.5">
                  <div>
                    <label class="text-[10px] text-gray-400 block mb-1">Free Delivery Over (Rs. / 0 = Off)</label>
                    <input id="v5w-free-del" type="number" min="0" value="0" placeholder="e.g. 5000" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-emeraldAcc font-bold" />
                  </div>
                  <label class="flex items-center gap-2 bg-card border border-emeraldAcc/40 rounded-xl px-2.5 py-2 mt-4 cursor-pointer text-[11px] font-bold text-emeraldAcc">
                    <input id="v5w-auto-sync" type="checkbox" checked class="accent-gold w-4 h-4 shrink-0" /> Auto-Sync POS Stock
                  </label>
                </div>
                <div class="grid grid-cols-3 gap-2">
                  <label class="flex items-center gap-1.5 bg-card border border-borderDark rounded-xl p-2 cursor-pointer text-[11px]">
                    <input id="v5w-cod" type="checkbox" checked class="accent-gold" /> Cash on Delivery
                  </label>
                  <label class="flex items-center gap-1.5 bg-card border border-borderDark rounded-xl p-2 cursor-pointer text-[11px]">
                    <input id="v5w-pickup" type="checkbox" checked class="accent-gold" /> Store Pickup
                  </label>
                  <label class="flex items-center gap-1.5 bg-card border border-borderDark rounded-xl p-2 cursor-pointer text-[11px]">
                    <input id="v5w-showbank" type="checkbox" checked class="accent-gold" /> Bank Transfer
                  </label>
                </div>
              </div>

              <div class="bg-obsidian border border-gold/30 rounded-2xl p-3 space-y-2.5">
                <p class="text-[10px] font-extrabold uppercase text-goldBright">Shop Bank Transfer Details (Shown on Webpage Checkout)</p>
                <div class="grid grid-cols-2 gap-2">
                  <input id="v5w-bank-name" type="text" placeholder="Bank Name (e.g. BOC / Sampath)" class="bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                  <input id="v5w-bank-branch" type="text" placeholder="Branch (e.g. Horana)" class="bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
                <div class="grid grid-cols-2 gap-2">
                  <input id="v5w-bank-holder" type="text" placeholder="Account Holder Name" class="bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                  <input id="v5w-bank-acc" type="text" placeholder="Account Number" class="bg-card border border-borderDark rounded-xl px-3 py-2 text-xs font-mono font-bold text-goldBright" />
                </div>
                <textarea id="v5w-bank-note" rows="2" placeholder="e.g. Transfer total &amp; send slip via WhatsApp to confirm your order." class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white"></textarea>
                <p class="text-[10px] text-gray-500"><i class="fa-solid fa-credit-card mr-1 text-gold"></i> Future Online Card Payment Gateway (PayHere / LankaQR) hook is pre-built in the storefront schema.</p>
              </div>
            </div>

            <!-- TAB 3: CATALOG SYNC (SAFE — NO COST PRICE) -->
            <div id="v5wpane-catalog" class="hidden space-y-2.5">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <p class="text-[11px] text-gray-300">Select POS items to publish. <b>Cost Price is NEVER exported.</b></p>
                <div class="flex gap-1.5">
                  <button type="button" onclick="AurexAdminV5.toggleAllWebItems(true)" class="px-2.5 py-1 rounded-lg bg-emeraldAcc/15 text-emeraldAcc font-bold text-[10.5px]">Select All</button>
                  <button type="button" onclick="AurexAdminV5.toggleAllWebItems(false)" class="px-2.5 py-1 rounded-lg bg-obsidian border border-borderDark text-gray-400 font-bold text-[10.5px]">None</button>
                  <button type="button" onclick="AurexAdminV5.reloadWebCatalog()" class="px-2.5 py-1 rounded-lg bg-gold/15 text-goldBright font-bold text-[10.5px]"><i class="fa-solid fa-rotate mr-1"></i>Sync Stock</button>
                </div>
              </div>
              <div id="v5w-catalog-list" class="space-y-1.5"></div>
            </div>
          </div>

          <div class="p-3.5 border-t border-borderDark flex gap-2">
            <button type="button" onclick="AurexAdminV5.publishShopWebpage()" class="flex-1 py-3 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shadow-lg active:scale-95 transition">
              <i class="fa-solid fa-rocket mr-1"></i> Publish / Update Isolated Shop Webpage
            </button>
          </div>
        </div>
      </div>

      <!-- MODAL D: DUAL FINANCIAL & BUDGET TAX / AUDIT REPORT ENGINE -->
      <div id="modal-v5-reports" class="fixed inset-0 z-[60] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
        <div class="bg-card border-t sm:border border-amberAcc/40 rounded-t-3xl sm:rounded-3xl w-full max-w-2xl h-[93vh] sm:h-[90vh] flex flex-col overflow-hidden">
          <div class="p-4 border-b border-borderDark flex items-center justify-between bg-obsidian/80">
            <div>
              <h3 class="text-sm font-extrabold text-white flex items-center gap-2"><i class="fa-solid fa-file-invoice text-amberAcc"></i> Dual Report Engine (Actual + Budget Tax/Audit)</h3>
              <p id="v5r-sub" class="text-[10.5px] text-goldBright font-mono mt-0.5">-</p>
            </div>
            <button type="button" onclick="B_close('modal-v5-reports')" class="w-8 h-8 rounded-full bg-card text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
          </div>

          <!-- Period Controls -->
          <div class="p-3 bg-obsidian border-b border-borderDark space-y-2 text-xs">
            <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              <button type="button" onclick="AurexAdminV5.setReportPreset('month')" class="px-2.5 py-1 rounded-lg bg-card border border-borderDark text-gray-200 font-bold text-[10.5px] shrink-0">This Month</button>
              <button type="button" onclick="AurexAdminV5.setReportPreset('last_month')" class="px-2.5 py-1 rounded-lg bg-card border border-borderDark text-gray-200 font-bold text-[10.5px] shrink-0">Last Month</button>
              <button type="button" onclick="AurexAdminV5.setReportPreset('fy')" class="px-2.5 py-1 rounded-lg bg-gold/15 border border-gold/40 text-goldBright font-bold text-[10.5px] shrink-0">SL Financial Year (Apr–Mar)</button>
              <button type="button" onclick="AurexAdminV5.setReportPreset('all')" class="px-2.5 py-1 rounded-lg bg-card border border-borderDark text-gray-200 font-bold text-[10.5px] shrink-0">All Time</button>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <input id="v5r-from" type="date" onchange="AurexAdminV5.computeReports()" class="bg-card border border-borderDark rounded-xl px-2.5 py-1.5 text-xs text-white" />
              <input id="v5r-to" type="date" onchange="AurexAdminV5.computeReports()" class="bg-card border border-borderDark rounded-xl px-2.5 py-1.5 text-xs text-white" />
            </div>
          </div>

          <div class="p-4 overflow-y-auto flex-1 space-y-4 text-xs">
            <!-- SECTION 1: TRUE / ACTUAL BUSINESS REPORT -->
            <div class="bg-obsidian border border-emeraldAcc/30 rounded-2xl p-3.5 space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <h4 class="font-extrabold text-emeraldAcc flex items-center gap-1.5"><i class="fa-solid fa-shield-check"></i> 1. True Business Report (100% Actual Figures)</h4>
                <div class="flex gap-1.5">
                  <button type="button" onclick="AurexAdminV5.printReport('real')" class="px-2.5 py-1 rounded-lg bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-bold text-[10.5px]"><i class="fa-solid fa-print mr-1"></i>A4 PDF</button>
                  <button type="button" onclick="AurexAdminV5.exportReportCSV('real')" class="px-2.5 py-1 rounded-lg bg-card border border-borderDark text-gray-200 font-bold text-[10.5px]"><i class="fa-solid fa-file-csv mr-1"></i>CSV</button>
                </div>
              </div>
              <div id="v5r-real-kpis" class="grid grid-cols-2 sm:grid-cols-4 gap-2"></div>
            </div>

            <!-- SECTION 2: BUDGET-CALIBRATED TAX / AUDIT REPORT -->
            <div class="bg-obsidian border border-gold/40 rounded-2xl p-3.5 space-y-3">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <h4 class="font-extrabold text-goldBright flex items-center gap-1.5"><i class="fa-solid fa-scale-balanced"></i> 2. Budget-Calibrated Tax / Audit Report</h4>
                <button type="button" onclick="AurexAdminV5.saveTaxPreset()" class="px-2.5 py-1 rounded-lg bg-gold/15 border border-gold/40 text-goldBright font-bold text-[10px]"><i class="fa-solid fa-bookmark mr-1"></i>Save Shop Preset</button>
              </div>
              <p class="text-[10.5px] text-gray-400">
                Selects a consistent subset of real bills across the period, re-sequences bill numbers with zero gaps, and aligns Purchases (COGS) &amp; Expenses mathematically. Actual POS database is never modified.
              </p>

              <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Target Sales Budget (Rs.)</label>
                  <input id="v5r-target-sales" type="number" min="0" step="1000" oninput="AurexAdminV5.computeReports()" placeholder="e.g. 2500000" class="w-full bg-card border border-gold/40 rounded-xl px-2.5 py-2 text-xs font-extrabold text-goldBright" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Quick Budget % of Actual</label>
                  <div class="grid grid-cols-4 gap-1">
                    <button type="button" onclick="AurexAdminV5.setBudgetPct(30)" class="py-2 rounded-lg bg-card border border-borderDark text-[10px] font-bold text-gray-200">30%</button>
                    <button type="button" onclick="AurexAdminV5.setBudgetPct(45)" class="py-2 rounded-lg bg-card border border-borderDark text-[10px] font-bold text-gray-200">45%</button>
                    <button type="button" onclick="AurexAdminV5.setBudgetPct(60)" class="py-2 rounded-lg bg-card border border-borderDark text-[10px] font-bold text-gray-200">60%</button>
                    <button type="button" onclick="AurexAdminV5.setBudgetPct(75)" class="py-2 rounded-lg bg-card border border-borderDark text-[10px] font-bold text-gray-200">75%</button>
                  </div>
                </div>
                <div class="col-span-2 sm:col-span-1">
                  <label class="text-[10px] text-gray-400 block mb-1">Max Net Profit Margin (%)</label>
                  <input id="v5r-target-margin" type="number" min="1" max="80" value="15" oninput="AurexAdminV5.computeReports()" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-white" />
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label class="flex items-center gap-2 bg-card border border-borderDark rounded-xl px-2.5 py-2 cursor-pointer text-[11px]">
                  <input id="v5r-reseq" type="checkbox" checked onchange="AurexAdminV5.computeReports()" class="accent-gold" />
                  <span>Clean Re-Sequence Bill # (No gaps)</span>
                </label>
                <label class="flex items-center gap-2 bg-card border border-borderDark rounded-xl px-2.5 py-2 cursor-pointer text-[11px]">
                  <input id="v5r-prioritize-inv" type="checkbox" checked onchange="AurexAdminV5.computeReports()" class="accent-gold" />
                  <span>Prioritize Formal Invoice / Bank Bills</span>
                </label>
              </div>

              <div id="v5r-budget-kpis" class="grid grid-cols-2 sm:grid-cols-4 gap-2"></div>

              <div class="grid grid-cols-2 gap-2 pt-1">
                <button type="button" onclick="AurexAdminV5.printReport('budget')" class="py-2.5 rounded-xl gold-gradient text-obsidian font-extrabold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition">
                  <i class="fa-solid fa-file-pdf"></i> Print / PDF Tax Statement
                </button>
                <button type="button" onclick="AurexAdminV5.exportReportCSV('budget')" class="py-2.5 rounded-xl bg-card border border-gold/40 text-goldBright font-extrabold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition">
                  <i class="fa-solid fa-file-csv"></i> Export Balanced Ledger CSV
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modals);
    window.B_close = (id) => B().closeModal(id);
  }

  // ==================== API METHODS ====================
  const api = {
    init() {
      try { injectAdminV5UI(); } catch (e) { console.warn('AdminV5 init:', e); }
    },

    async saveStoreWorkerUrl() {
      const url = (document.getElementById('sys-store-url')?.value || '').trim().replace(/\/+$/, '');
      await getDb().collection('aurex_system').doc('config').set({ storeWorkerUrl: url, updatedAt: Date.now() }, { merge: true });
      B().showToast('Storefront Engine URL saved!');
    },

    // -------------------- 1. NO-CODE SHOP STUDIO --------------------
    async openShopStudioModal(shopId) {
      activeShopId = shopId;
      const s = getShop(shopId);
      if (!s) return;
      document.getElementById('v5s-sub').textContent = `${s.shopName || shopId} (${shopId})`;

      const flags = s.features || {};
      document.getElementById('v5s-feat-list').innerHTML = V5_FEATURES.map(f => {
        const defaultOn = f.key !== 'backups' && f.key !== 'onlineStore';
        const checked = flags[f.key] !== undefined ? Boolean(flags[f.key]) : defaultOn;
        return `
          <label class="flex items-center justify-between gap-3 bg-obsidian border border-borderDark rounded-xl px-3 py-2.5 cursor-pointer">
            <div class="flex items-start gap-2.5 min-w-0">
              <i class="fa-solid ${f.icon} mt-0.5 text-sm shrink-0"></i>
              <div class="min-w-0">
                <p class="font-bold text-white text-xs">${f.label}</p>
                <p class="text-[10px] text-gray-400 leading-snug">${f.desc}</p>
              </div>
            </div>
            <input id="v5f-${f.key}" type="checkbox" ${checked ? 'checked' : ''} class="accent-gold w-5 h-5 shrink-0" />
          </label>`;
      }).join('');

      const locks = s.clientLocks || {};
      document.getElementById('v5s-lock-list').innerHTML = V5_CLIENT_LOCKS.map(lk => {
        const checked = locks[lk.key] !== undefined ? Boolean(locks[lk.key]) : lk.defaultVal;
        return `
          <label class="flex items-center justify-between gap-3 bg-obsidian border border-borderDark rounded-xl px-3 py-2.5 cursor-pointer">
            <div class="min-w-0">
              <p class="font-bold text-white text-xs">${lk.label}</p>
              <p class="text-[10px] text-gray-400 leading-snug">${lk.desc}</p>
            </div>
            <input id="v5lk-${lk.key}" type="checkbox" ${checked ? 'checked' : ''} class="accent-gold w-5 h-5 shrink-0" />
          </label>`;
      }).join('');

      // Load live workspace shopSettings/config
      studioServices = [];
      try {
        const ws = await window.getShopWorkspaceRef(shopId);
        const cfgSnap = await ws.collection('shopSettings').doc('config').get();
        const cfg = cfgSnap.exists ? (cfgSnap.data() || {}) : {};
        document.getElementById('v5b-name').value = cfg.shopName || s.shopName || '';
        document.getElementById('v5b-phone').value = cfg.shopPhone || s.ownerPhone || '';
        document.getElementById('v5b-address').value = cfg.shopAddress || s.shopAddress || '';
        document.getElementById('v5b-printer').value = cfg.printerWidth || '58mm';
        document.getElementById('v5b-prefix').value = cfg.billPrefix || s.billPrefix || 'AX';
        document.getElementById('v5b-accent').value = cfg.accentTheme || '';
        document.getElementById('v5b-footer').value = cfg.receiptFooter || `Thank you for shopping at ${s.shopName || 'our store'}!`;
        studioServices = Array.isArray(cfg.quickServices) ? cfg.quickServices.map(x => ({ ...x })) : [];
      } catch (e) {
        console.warn('Studio cfg fetch:', e);
      }
      api.renderStudioServices();
      api.setStudioTab('feat');
      B().openModal('modal-v5-studio');
    },

    setStudioTab(tab) {
      ['feat', 'lock', 'brand'].forEach(t => {
        document.getElementById('v5spane-' + t)?.classList.toggle('hidden', t !== tab);
        const btn = document.getElementById('v5stab-' + t);
        if (btn) btn.className = t === tab
          ? 'px-3 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0'
          : 'px-3 py-1.5 rounded-xl text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0';
      });
    },

    applyStudioPreset(preset) {
      const sets = {
        pos_only: new Set(['pos', 'bills', 'printing', 'whatsappShare']),
        retail_clean: new Set(['pos', 'customers', 'stock', 'bills', 'reports', 'quickServices', 'printing', 'whatsappShare']),
        enterprise: new Set(['pos', 'customers', 'stock', 'bills', 'bizLoans', 'reports', 'invoices', 'quickServices', 'ai', 'onlineStore', 'printing', 'whatsappShare'])
      };
      const onSet = sets[preset] || sets.enterprise;
      V5_FEATURES.forEach(f => {
        const cb = document.getElementById('v5f-' + f.key);
        if (cb) cb.checked = onSet.has(f.key);
      });
    },

    renderStudioServices() {
      const el = document.getElementById('v5b-services-list');
      if (!el) return;
      if (!studioServices.length) {
        el.innerHTML = `<p class="text-[11px] text-gray-500 text-center py-2">No quick services configured.</p>`;
        return;
      }
      el.innerHTML = studioServices.map((sv, i) => `
        <div class="bg-card border border-borderDark rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2">
          <span class="font-bold text-white truncate">${esc(sv.name)}</span>
          <div class="flex items-center gap-2 shrink-0">
            <input type="number" value="${sv.price}" onchange="AurexAdminV5.editStudioServicePrice(${i}, this.value)" class="w-16 bg-obsidian border border-borderDark rounded px-1.5 py-0.5 text-right text-goldBright font-bold" />
            <button type="button" onclick="AurexAdminV5.removeStudioService(${i})" class="text-crimsonAcc text-xs"><i class="fa-solid fa-trash"></i></button>
          </div>
        </div>`).join('');
    },

    editStudioServicePrice(i, v) { if (studioServices[i]) studioServices[i].price = Math.max(0, Number(v || 0)); },
    removeStudioService(i) { studioServices.splice(i, 1); api.renderStudioServices(); },
    addStudioService() {
      const name = document.getElementById('v5b-new-svc-name').value.trim();
      const price = Math.max(0, Number(document.getElementById('v5b-new-svc-price').value || 0));
      if (!name || price <= 0) { B().showToast('Enter service name & price', 'error'); return; }
      studioServices.push({ id: 'svc_' + Date.now(), name, icon: 'fa-bolt', price, cost: 0 });
      document.getElementById('v5b-new-svc-name').value = '';
      document.getElementById('v5b-new-svc-price').value = '';
      api.renderStudioServices();
    },

    async saveShopStudio() {
      if (!activeShopId) return;
      const features = {};
      V5_FEATURES.forEach(f => {
        const cb = document.getElementById('v5f-' + f.key);
        features[f.key] = cb ? cb.checked : true;
      });
      const clientLocks = {};
      V5_CLIENT_LOCKS.forEach(lk => {
        const cb = document.getElementById('v5lk-' + lk.key);
        clientLocks[lk.key] = cb ? cb.checked : lk.defaultVal;
      });

      const shopName = document.getElementById('v5b-name').value.trim();
      const billPrefix = (document.getElementById('v5b-prefix').value.trim() || 'AX').toUpperCase();
      try {
        await getDb().collection('aurex_vault').doc(activeShopId).update({
          features, clientLocks,
          ...(shopName ? { shopName } : {}),
          billPrefix,
          updatedAt: Date.now()
        });

        const ws = await window.getShopWorkspaceRef(activeShopId);
        await ws.collection('shopSettings').doc('config').set({
          shopName: shopName || getShop(activeShopId)?.shopName || 'Aurex POS',
          shopPhone: document.getElementById('v5b-phone').value.trim(),
          shopAddress: document.getElementById('v5b-address').value.trim(),
          printerWidth: document.getElementById('v5b-printer').value || '58mm',
          billPrefix,
          accentTheme: document.getElementById('v5b-accent').value || '',
          receiptFooter: document.getElementById('v5b-footer').value.trim(),
          quickServices: studioServices
        }, { merge: true });

        B().closeModal('modal-v5-studio');
        B().showToast(`Shop Studio settings pushed LIVE to ${activeShopId}!`);
      } catch (e) {
        B().showToast('Save error: ' + e.message, 'error');
      }
    },

    // -------------------- 2. CUSTOM USERS & STRICT RBAC --------------------
    async openUsersModal(shopId) {
      activeShopId = shopId;
      const s = getShop(shopId);
      if (!s) return;
      document.getElementById('v5u-sub').textContent = `${s.shopName || shopId} (${shopId})`;
      api.renderPermsMatrix();
      api.resetUserForm();
      B().openModal('modal-v5-users');
      await api.loadShopUsers();
    },

    renderPermsMatrix() {
      const grid = document.getElementById('v5u-perms-grid');
      if (!grid) return;
      grid.innerHTML = PERM_META.map(p => `
        <label class="flex items-center justify-between gap-2 bg-card border border-borderDark rounded-xl px-2.5 py-2 cursor-pointer">
          <span class="text-[11px] font-semibold text-gray-200 truncate">${p.label}</span>
          <input id="v5p-${p.key}" type="checkbox" class="accent-gold w-4 h-4 shrink-0" />
        </label>`).join('');
    },

    applyRolePreset(roleKey) {
      const preset = ROLE_PRESETS[roleKey];
      if (!preset) return;
      PERM_META.forEach(p => {
        const cb = document.getElementById('v5p-' + p.key);
        if (cb) cb.checked = Boolean(preset.perms[p.key]);
      });
    },

    resetUserForm() {
      document.getElementById('v5u-mode').value = 'create';
      document.getElementById('v5u-form-title').innerHTML = '<i class="fa-solid fa-user-plus mr-1"></i> Create Custom User Account';
      document.getElementById('v5u-edit-badge').classList.add('hidden');
      const un = document.getElementById('v5u-username');
      un.value = ''; un.disabled = false;
      document.getElementById('v5u-pw-lbl').textContent = 'Password * (min 4)';
      document.getElementById('v5u-password').value = '';
      document.getElementById('v5u-display').value = '';
      document.getElementById('v5u-role').value = 'cashier_strict';
      document.getElementById('v5u-single-dev').checked = false;
      api.applyRolePreset('cashier_strict');
    },

    async loadShopUsers() {
      const listEl = document.getElementById('v5u-list');
      listEl.innerHTML = `<div class="text-center py-4 text-gray-400"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Loading users...</div>`;
      try {
        const snap = await getDb().collection('aurex_users').where('shopId', '==', activeShopId).get();
        shopUsersCache = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        document.getElementById('v5u-count').textContent = String(shopUsersCache.length);

        if (!shopUsersCache.length) {
          listEl.innerHTML = `<div class="bg-obsidian border border-borderDark rounded-xl p-4 text-center text-gray-500">No custom users created for this shop yet. Create one below!</div>`;
          return;
        }
        listEl.innerHTML = shopUsersCache.map(u => {
          const onTabs = ['tabPOS', 'tabClients', 'tabStock', 'tabBills', 'tabLoans', 'tabReports', 'tabInvoices']
            .filter(k => u.permissions?.[k]).map(k => k.replace('tab', '')).join(', ') || 'None';
          return `
            <div class="bg-obsidian border ${u.active ? 'border-borderDark' : 'border-crimsonAcc/40 opacity-75'} rounded-xl p-3 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="font-mono text-xs font-extrabold text-goldBright">${esc(u.username)}</span>
                  <span class="text-[9.5px] font-bold px-2 py-0.5 rounded-full ${u.active ? 'bg-emeraldAcc/15 text-emeraldAcc' : 'bg-crimsonAcc/20 text-crimsonAcc'}">${u.active ? 'ACTIVE' : 'KICKED / OFF'}</span>
                  <span class="text-[9.5px] px-1.5 py-0.5 rounded bg-card text-gray-300">${esc(u.role || 'custom')}</span>
                </div>
                <p class="text-xs font-bold text-white mt-0.5">${esc(u.displayName || u.username)}</p>
                <p class="text-[10px] text-gray-400 truncate">Visible Tabs: <b class="text-gray-200">${esc(onTabs)}</b></p>
                <p class="text-[10px] text-gray-400 mt-0.5">
                  Device: <b class="font-mono text-goldBright">${esc(u.boundDeviceId || 'Not logged in yet')}</b>${u.singleDeviceOnly ? ' <span class="text-amberAcc font-bold">(1-Device Lock)</span>' : ''}${u.lastLoginAt ? ` • Last Login: <b class="text-gray-200">${new Date(u.lastLoginAt).toLocaleString('en-GB', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' })}</b>` : ''}
                </p>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button type="button" onclick="AurexAdminV5.toggleUserActive('${esc(u.username)}')" title="Instant Kill Switch" class="px-2 py-1.5 rounded-lg ${u.active ? 'bg-crimsonAcc/15 text-crimsonAcc' : 'bg-emeraldAcc/15 text-emeraldAcc'} font-bold text-[10px]">
                  ${u.active ? 'Disable' : 'Enable'}
                </button>
                <button type="button" onclick="AurexAdminV5.editUser('${esc(u.username)}')" class="px-2 py-1.5 rounded-lg bg-gold/15 text-goldBright font-bold text-[10px]"><i class="fa-solid fa-pen"></i></button>
                <button type="button" onclick="AurexAdminV5.deleteUser('${esc(u.username)}')" class="px-2 py-1.5 rounded-lg bg-card text-crimsonAcc font-bold text-[10px]"><i class="fa-solid fa-trash"></i></button>
              </div>
            </div>`;
        }).join('');
      } catch (e) {
        listEl.innerHTML = `<div class="text-crimsonAcc text-center py-3">Error loading users: ${esc(e.message)} (Publish Firestore Rules v5!)</div>`;
      }
    },

    editUser(username) {
      const u = shopUsersCache.find(x => x.username === username);
      if (!u) return;
      document.getElementById('v5u-mode').value = 'edit';
      document.getElementById('v5u-form-title').innerHTML = `<i class="fa-solid fa-user-pen mr-1"></i> Edit User: ${esc(username)}`;
      document.getElementById('v5u-edit-badge').classList.remove('hidden');
      const un = document.getElementById('v5u-username');
      un.value = u.username; un.disabled = true;
      document.getElementById('v5u-pw-lbl').textContent = 'New Password (blank = keep current)';
      document.getElementById('v5u-password').value = '';
      document.getElementById('v5u-display').value = u.displayName || '';
      document.getElementById('v5u-role').value = ROLE_PRESETS[u.role] ? u.role : 'cashier_strict';
      document.getElementById('v5u-single-dev').checked = Boolean(u.singleDeviceOnly);
      PERM_META.forEach(p => {
        const cb = document.getElementById('v5p-' + p.key);
        if (cb) cb.checked = Boolean(u.permissions?.[p.key]);
      });
    },

    async saveUserAccount() {
      const mode = document.getElementById('v5u-mode').value;
      const username = document.getElementById('v5u-username').value.trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '');
      const rawPw = document.getElementById('v5u-password').value.trim();
      const displayName = document.getElementById('v5u-display').value.trim() || username;
      const role = document.getElementById('v5u-role').value;
      const singleDeviceOnly = document.getElementById('v5u-single-dev').checked;

      if (!username || username.length < 3) { B().showToast('Username must be at least 3 chars (a-z, 0-9, _)', 'error'); return; }
      if (mode === 'create' && rawPw.length < 4) { B().showToast('Password must be at least 4 characters', 'error'); return; }
      if (mode === 'edit' && rawPw && rawPw.length < 4) { B().showToast('New password must be at least 4 characters', 'error'); return; }

      const permissions = {};
      PERM_META.forEach(p => { permissions[p.key] = Boolean(document.getElementById('v5p-' + p.key)?.checked); });

      const s = getShop(activeShopId);
      const ref = getDb().collection('aurex_users').doc(username);

      try {
        if (mode === 'create') {
          const ex = await ref.get();
          if (ex.exists) { B().showToast(`Username "${username}" is already taken!`, 'error'); return; }
          const passwordHash = await hashPin(rawPw);
          await ref.set({
            username,
            passwordHash,
            displayName,
            shopId: activeShopId,
            workspaceId: s?.workspaceId || activeShopId,
            role,
            active: true,
            singleDeviceOnly,
            boundDeviceId: null,
            permissions,
            createdAt: Date.now(),
            updatedAt: Date.now()
          });
          B().showToast(`User "${username}" created!`);
          if (s?.ownerPhone && confirm(`User "${username}" created!\nSend login details via WhatsApp to ${s.shopName}?`)) {
            const msg = [
              `*AUREX POS — Staff User Login Created* 🔐`,
              `Shop: *${s.shopName}*`,
              `Staff: ${displayName} (${role})`,
              `Username: *${username}*`,
              `Password: *${rawPw}*`,
              getState().sys?.appUrl ? `App Link: ${getState().sys.appUrl}` : ''
            ].filter(Boolean).join('\n');
            window.open(`https://wa.me/${formatWA(s.ownerPhone)}?text=${encodeURIComponent(msg)}`, '_blank');
          }
        } else {
          const payload = { displayName, role, singleDeviceOnly, permissions, updatedAt: Date.now() };
          if (rawPw) payload.passwordHash = await hashPin(rawPw);
          if (!singleDeviceOnly) payload.boundDeviceId = null;
          await ref.update(payload);
          B().showToast(`User "${username}" updated LIVE!`);
        }
        api.resetUserForm();
        await api.loadShopUsers();
      } catch (e) {
        B().showToast('User save error: ' + e.message, 'error');
      }
    },

    async toggleUserActive(username) {
      const u = shopUsersCache.find(x => x.username === username);
      if (!u) return;
      const next = !u.active;
      await getDb().collection('aurex_users').doc(username).update({ active: next, updatedAt: Date.now() });
      B().showToast(next ? `${username} enabled!` : `${username} DISABLED (auto-logged out)!`);
      await api.loadShopUsers();
    },

    async deleteUser(username) {
      if (!confirm(`Delete user "${username}" permanently?`)) return;
      await getDb().collection('aurex_users').doc(username).delete();
      B().showToast(`User "${username}" deleted`);
      await api.loadShopUsers();
    },

    // -------------------- 3. 1-SHOP = 1-WEBPAGE BUILDER --------------------
    async openWebpageModal(shopId) {
      activeShopId = shopId;
      const s = getShop(shopId);
      if (!s) return;
      document.getElementById('v5w-sub').textContent = `${s.shopName || shopId} (${shopId}) — Isolated Storefront`;

      const existingSlug = s.storeSlug || slugify(s.shopName || shopId);
      let pub = {};
      try {
        if (s.storeSlug) {
          const snap = await getDb().collection('public_stores').doc(s.storeSlug).get();
          if (snap.exists) pub = snap.data() || {};
        }
      } catch (e) {}

      document.getElementById('v5w-enabled').checked = pub.enabled !== undefined ? Boolean(pub.enabled) : Boolean(s.storeEnabled);
      document.getElementById('v5w-slug').value = existingSlug;
      document.getElementById('v5w-theme').value = pub.theme || 'baloon-light';
      const acc = pub.accentColor || STORE_THEMES[pub.theme || 'baloon-light']?.accent || '#2563eb';
      document.getElementById('v5w-accent').value = acc;
      document.getElementById('v5w-accent-hex').value = acc;
      document.getElementById('v5w-title').value = pub.shopName || s.shopName || '';
      document.getElementById('v5w-city').value = pub.city || '';
      document.getElementById('v5w-tagline').value = pub.tagline || `Order directly from ${s.shopName || 'our shop'} — Fast & Reliable`;
      document.getElementById('v5w-notice').value = pub.announcement || '';
      if (document.getElementById('v5w-promo-badge')) document.getElementById('v5w-promo-badge').value = pub.promoBadge || '⚡ LIVE STORE DEALS';
      if (document.getElementById('v5w-hero-banner')) document.getElementById('v5w-hero-banner').value = pub.heroBannerUrl || '';
      document.getElementById('v5w-logo').value = pub.logoUrl || '';
      api.refreshLogoPreview();
      document.getElementById('v5w-maps').value = pub.googleMapsUrl || '';
      document.getElementById('v5w-addr').value = pub.address || s.shopAddress || '';
      document.getElementById('v5w-hours').value = pub.hours || 'Mon–Sat: 8:30 AM – 7:30 PM';
      document.getElementById('v5w-seo-desc').value = pub.seoDescription || `Shop online at ${s.shopName || 'our store'}. Browse live prices and order directly via WhatsApp or Bank Transfer.`;

      document.getElementById('v5w-wa').value = pub.whatsapp || s.ownerPhone || '';
      document.getElementById('v5w-delfee').value = pub.deliveryFee ?? 350;
      if (document.getElementById('v5w-free-del')) document.getElementById('v5w-free-del').value = pub.freeDeliveryOver ?? 0;
      if (document.getElementById('v5w-auto-sync')) document.getElementById('v5w-auto-sync').checked = pub.autoSyncStock !== false;
      document.getElementById('v5w-cod').checked = pub.allowCOD !== false;
      document.getElementById('v5w-pickup').checked = pub.allowPickup !== false;
      document.getElementById('v5w-showbank').checked = pub.showBankDetails !== false;
      document.getElementById('v5w-bank-name').value = pub.bankDetails?.bankName || '';
      document.getElementById('v5w-bank-branch').value = pub.bankDetails?.branch || '';
      document.getElementById('v5w-bank-holder').value = pub.bankDetails?.accountName || '';
      document.getElementById('v5w-bank-acc').value = pub.bankDetails?.accountNumber || '';
      document.getElementById('v5w-bank-note').value = pub.bankDetails?.note || 'Transfer the order total and send your payment slip via WhatsApp to confirm.';

      api.updateWebUrlPreview();
      api.setWebTab('design');
      B().openModal('modal-v5-webpage');
      await api.reloadWebCatalog(pub.products || null);
    },

    setWebTab(tab) {
      ['design', 'pay', 'catalog'].forEach(t => {
        document.getElementById('v5wpane-' + t)?.classList.toggle('hidden', t !== tab);
        const b = document.getElementById('v5wtab-' + t);
        if (b) b.className = t === tab
          ? 'px-3 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0'
          : 'px-3 py-1.5 rounded-xl text-[11px] font-bold bg-card border border-borderDark text-gray-300 shrink-0';
      });
    },

    onWebThemeChange() {
      const k = document.getElementById('v5w-theme').value;
      const th = STORE_THEMES[k];
      if (th) {
        document.getElementById('v5w-accent').value = th.accent;
        document.getElementById('v5w-accent-hex').value = th.accent;
      }
    },

    updateWebUrlPreview() {
      const slug = slugify(document.getElementById('v5w-slug')?.value || '');
      const base = (getState().sys?.storeWorkerUrl || 'https://aurex-pos.charukasithum999.workers.dev').replace(/\/+$/, '');
      document.getElementById('v5w-live-url').textContent = `${base}/shop/${slug || 'shop-slug'}`;
    },

    copyWebUrl() {
      const u = document.getElementById('v5w-live-url')?.textContent || '';
      if (u) { navigator.clipboard?.writeText(u); B().showToast('Shop Webpage URL copied!'); }
    },

    openWebPreview() {
      const u = document.getElementById('v5w-live-url')?.textContent || '';
      if (u.startsWith('http')) window.open(u + '?fresh=1', '_blank');
    },

    whatsappWebUrl() {
      const u = document.getElementById('v5w-live-url')?.textContent || '';
      const s = getShop(activeShopId);
      if (!u.startsWith('http')) return;
      const qr = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(u)}`;
      const msg = [
        `*${s?.shopName || 'Your Shop'} — Online Webpage is LIVE!* 🌐✨`,
        `Shop Link: ${u}`,
        `Shop QR Code: ${qr}`,
        ``,
        `Customers can browse your live prices and send orders directly to your Aurex POS!`
      ].join('\n');
      window.open(`https://wa.me/${formatWA(s?.ownerPhone || '')}?text=${encodeURIComponent(msg)}`, '_blank');
    },

    async reloadWebCatalog(existingPublished = null) {
      const el = document.getElementById('v5w-catalog-list');
      el.innerHTML = `<div class="text-center py-4 text-gray-400"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Loading shop POS stock...</div>`;
      try {
        const ws = await window.getShopWorkspaceRef(activeShopId);
        const snap = await ws.collection('products').get();
        const prevMap = {};
        if (Array.isArray(existingPublished)) {
          existingPublished.forEach(p => { prevMap[p.id] = p; });
        }
        webCatalogItems = snap.docs.map(d => {
          const p = d.data() || {};
          const prev = prevMap[d.id];
          return {
            id: d.id,
            name: p.name || 'Item',
            sku: p.sku || '',
            category: p.category || 'General',
            price: Number(p.sellingPrice || 0),
            comparePrice: Number(p.comparePrice || prev?.comparePrice || 0),
            description: p.description || prev?.description || '',
            isFeatured: Boolean(p.isFeatured || prev?.isFeatured),
            stock: Number(p.stock || 0),
            imageUrl: p.imageUrl || prev?.imageUrl || '',
            selected: existingPublished ? (p.showOnline === false ? false : Boolean(prev || p.showOnline)) : (p.showOnline !== false && Number(p.stock || 0) > 0)
          };
        }).sort((a, b) => a.name.localeCompare(b.name));
        api.renderWebCatalogList();
      } catch (e) {
        el.innerHTML = `<div class="text-crimsonAcc text-center py-3">Failed to load stock: ${esc(e.message)}</div>`;
      }
    },

    renderWebCatalogList() {
      const el = document.getElementById('v5w-catalog-list');
      const selCount = webCatalogItems.filter(x => x.selected).length;
      document.getElementById('v5w-cat-cnt').textContent = `${selCount}/${webCatalogItems.length}`;
      if (!webCatalogItems.length) {
        el.innerHTML = `<div class="text-center py-6 text-gray-500">No products in this shop's POS stock yet.</div>`;
        return;
      }
      el.innerHTML = webCatalogItems.map((it, idx) => `
        <div class="bg-obsidian border ${it.selected ? 'border-emeraldAcc/40' : 'border-borderDark opacity-65'} rounded-xl p-2.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <label class="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
              <input type="checkbox" ${it.selected ? 'checked' : ''} onchange="AurexAdminV5.toggleWebItem(${idx}, this.checked)" class="accent-gold w-4 h-4 shrink-0" />
              ${it.imageUrl
                ? `<img src="${esc(it.imageUrl)}" alt="" onerror="this.style.display='none'" class="w-10 h-10 rounded-lg object-cover border border-gold/40 shrink-0 bg-card" />`
                : `<div class="w-10 h-10 rounded-lg bg-card border border-borderDark flex items-center justify-center text-gray-500 text-xs shrink-0"><i class="fa-regular fa-image"></i></div>`}
              <div class="min-w-0">
                <p class="font-bold text-white truncate">${esc(it.name)}</p>
                <p class="text-[10px] text-gray-400">${esc(it.category)} • Stock: ${it.stock} • <b class="text-goldBright">${B().fmtRs(it.price)}</b></p>
              </div>
            </label>
            <label class="px-2.5 py-1.5 rounded-lg bg-sky-500/20 border border-sky-400/50 text-sky-300 font-bold text-[10.5px] cursor-pointer shrink-0 active:scale-95 transition flex items-center gap-1" title="Upload Product Photo">
              <i class="fa-solid fa-camera"></i><span>${it.imageUrl ? 'Change' : 'Photo'}</span>
              <input type="file" accept="image/*" onchange="AurexAdminV5.uploadWebItemPhoto(${idx}, event)" class="hidden" />
            </label>
          </div>
          <div class="flex items-center gap-1.5">
            <input type="url" value="${esc(it.imageUrl)}" placeholder="Photo URL (or tap Photo button above to upload)"
              onchange="AurexAdminV5.setWebItemImg(${idx}, this.value)"
              class="flex-1 bg-card border border-borderDark rounded-lg px-2.5 py-1 text-[11px] text-gray-200" />
            ${it.imageUrl ? `<button type="button" onclick="AurexAdminV5.setWebItemImg(${idx}, '')" class="px-2 py-1 rounded-lg bg-crimsonAcc/15 text-crimsonAcc text-[10.5px] font-bold" title="Remove Photo">✕</button>` : ''}
          </div>
        </div>`).join('');
    },

    refreshLogoPreview() {
      const url = (document.getElementById('v5w-logo')?.value || '').trim();
      const img = document.getElementById('v5w-logo-prev');
      if (!img) return;
      if (url) { img.src = url; img.classList.remove('hidden'); }
      else { img.src = ''; img.classList.add('hidden'); }
    },

    async uploadWebHeroBanner(ev) {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      B().showToast('Uploading hero cover banner...');
      try {
        const url = await uploadToCloudinaryAdmin(file, 'branding', 1280);
        document.getElementById('v5w-hero-banner').value = url;
        B().showToast('Hero banner uploaded! Click Publish to go live.');
      } catch (e) {
        B().showToast(e.message || 'Banner upload failed', 'error');
      }
    },

    async uploadWebLogo(ev) {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      B().showToast('Uploading shop logo to Cloudinary...');
      try {
        const url = await uploadToCloudinaryAdmin(file, 'branding', 512);
        document.getElementById('v5w-logo').value = url;
        api.refreshLogoPreview();
        B().showToast('Shop logo uploaded! Click Publish to update webpage.');
      } catch (e) {
        B().showToast(e.message || 'Logo upload failed', 'error');
      }
    },

    async uploadWebItemPhoto(idx, ev) {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file || !webCatalogItems[idx]) return;
      const item = webCatalogItems[idx];
      B().showToast(`Uploading photo for "${item.name}"...`);
      try {
        const url = await uploadToCloudinaryAdmin(file, 'products', 900);
        item.imageUrl = url;
        api.renderWebCatalogList();
        // Also save imageUrl back to the shop's POS product doc so POS & Webpage stay in sync!
        try {
          const ws = await window.getShopWorkspaceRef(activeShopId);
          await ws.collection('products').doc(item.id).set({ imageUrl: url }, { merge: true });
        } catch (syncErr) { console.warn('POS product photo sync:', syncErr); }
        B().showToast(`Photo uploaded for "${item.name}"! Click Publish to go live.`);
      } catch (e) {
        B().showToast(e.message || 'Photo upload failed', 'error');
      }
    },

    toggleWebItem(idx, val) { if (webCatalogItems[idx]) webCatalogItems[idx].selected = val; api.renderWebCatalogList(); },
    async setWebItemImg(idx, val) {
      if (!webCatalogItems[idx]) return;
      const clean = String(val || '').trim();
      webCatalogItems[idx].imageUrl = clean;
      api.renderWebCatalogList();
      try {
        const ws = await window.getShopWorkspaceRef(activeShopId);
        await ws.collection('products').doc(webCatalogItems[idx].id).set({ imageUrl: clean }, { merge: true });
      } catch (e) {}
    },
    toggleAllWebItems(val) { webCatalogItems.forEach(x => x.selected = val); api.renderWebCatalogList(); },

    async publishShopWebpage() {
      const s = getShop(activeShopId);
      if (!s) return;
      const slug = slugify(document.getElementById('v5w-slug').value);
      if (!slug || slug.length < 3) { B().showToast('Enter a valid URL slug (min 3 letters)', 'error'); return; }

      try {
        // Strict 1-Shop = 1-Webpage collision guard
        const existingDoc = await getDb().collection('public_stores').doc(slug).get();
        if (existingDoc.exists && existingDoc.data()?.shopId && existingDoc.data().shopId !== activeShopId) {
          B().showToast(`Slug "${slug}" already belongs to another shop! Pick a unique slug.`, 'error');
          return;
        }

        // If shop changed its slug, remove old slug doc so each shop has strictly ONE webpage
        if (s.storeSlug && s.storeSlug !== slug) {
          await getDb().collection('public_stores').doc(s.storeSlug).delete().catch(() => {});
        }

        const enabled = document.getElementById('v5w-enabled').checked;
        const themeKey = document.getElementById('v5w-theme').value || 'obsidian-gold';
        const th = STORE_THEMES[themeKey] || STORE_THEMES['obsidian-gold'];
        const accentColor = document.getElementById('v5w-accent').value || th.accent;

        // Safe public products array — ZERO costPrice!
        const publicProducts = webCatalogItems.filter(x => x.selected).map(x => ({
          id: x.id,
          name: x.name,
          sku: x.sku,
          category: x.category,
          price: x.price,
          comparePrice: Number(x.comparePrice || 0),
          description: x.description || '',
          isFeatured: Boolean(x.isFeatured),
          inStock: x.stock > 0,
          stockQty: x.stock,
          imageUrl: x.imageUrl || ''
        }));

        const payload = {
          slug,
          shopId: activeShopId,
          workspaceId: s.workspaceId || activeShopId,
          enabled,
          theme: themeKey,
          themeColors: { bg: th.bg, card: th.card, text: th.text, accent: accentColor },
          accentColor,
          shopName: document.getElementById('v5w-title').value.trim() || s.shopName,
          businessType: s.businessType || 'General Store',
          city: document.getElementById('v5w-city').value.trim(),
          tagline: document.getElementById('v5w-tagline').value.trim(),
          announcement: document.getElementById('v5w-notice').value.trim(),
          promoBadge: (document.getElementById('v5w-promo-badge')?.value || '').trim(),
          heroBannerUrl: (document.getElementById('v5w-hero-banner')?.value || '').trim(),
          logoUrl: document.getElementById('v5w-logo').value.trim(),
          googleMapsUrl: document.getElementById('v5w-maps').value.trim(),
          address: document.getElementById('v5w-addr').value.trim(),
          hours: document.getElementById('v5w-hours').value.trim(),
          seoDescription: document.getElementById('v5w-seo-desc').value.trim(),
          whatsapp: document.getElementById('v5w-wa').value.trim(),
          deliveryFee: Math.max(0, Number(document.getElementById('v5w-delfee').value || 0)),
          freeDeliveryOver: Math.max(0, Number(document.getElementById('v5w-free-del')?.value || 0)),
          autoSyncStock: document.getElementById('v5w-auto-sync') ? document.getElementById('v5w-auto-sync').checked : true,
          autoSyncNewItems: true,
          allowCOD: document.getElementById('v5w-cod').checked,
          allowPickup: document.getElementById('v5w-pickup').checked,
          showBankDetails: document.getElementById('v5w-showbank').checked,
          bankDetails: {
            bankName: document.getElementById('v5w-bank-name').value.trim(),
            branch: document.getElementById('v5w-bank-branch').value.trim(),
            accountName: document.getElementById('v5w-bank-holder').value.trim(),
            accountNumber: document.getElementById('v5w-bank-acc').value.trim(),
            note: document.getElementById('v5w-bank-note').value.trim()
          },
          onlinePayment: { enabled: false, gateway: 'none' },
          products: publicProducts,
          updatedAt: Date.now()
        };

        await getDb().collection('public_stores').doc(slug).set(payload);
        await getDb().collection('aurex_vault').doc(activeShopId).update({
          storeSlug: slug,
          storeEnabled: enabled,
          'features.onlineStore': enabled,
          updatedAt: Date.now()
        });

        B().showToast(enabled ? `Webpage LIVE (/shop/${slug}) with ${publicProducts.length} items!` : `Webpage saved (Offline/Draft)`);
        B().closeModal('modal-v5-webpage');
      } catch (e) {
        B().showToast('Publish error: ' + e.message, 'error');
      }
    },

    // -------------------- 4. DUAL FINANCIAL & BUDGET TAX REPORT ENGINE --------------------
    async openReportsModal(shopId) {
      activeShopId = shopId;
      const s = getShop(shopId);
      if (!s) return;
      document.getElementById('v5r-sub').textContent = `${s.shopName || shopId} (${shopId})`;
      document.getElementById('v5r-real-kpis').innerHTML = `<div class="col-span-4 text-center py-4 text-gray-400"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Loading live shop ledger...</div>`;
      document.getElementById('v5r-budget-kpis').innerHTML = '';
      B().openModal('modal-v5-reports');

      try {
        const ws = await window.getShopWorkspaceRef(shopId);
        const [bSnap, tSnap, pSnap, cSnap, lSnap, iSnap, mSnap] = await Promise.all([
          ws.collection('bills').get(),
          ws.collection('transactions').get(),
          ws.collection('products').get(),
          ws.collection('customers').get(),
          ws.collection('bizLoans').get(),
          ws.collection('invoices').get().catch(() => ({ docs: [] })),
          ws.collection('managerLogs').get().catch(() => ({ docs: [] }))
        ]);
        const allB = bSnap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        reportCache = {
          shop: s,
          allBills: allB,
          bills: allB.filter(b => b.status !== 'Voided'),
          transactions: tSnap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)),
          products: pSnap.docs.map(d => ({ id: d.id, ...d.data() })),
          customers: cSnap.docs.map(d => ({ id: d.id, ...d.data() })),
          bizLoans: lSnap.docs.map(d => ({ id: d.id, ...d.data() })),
          invoices: iSnap.docs.map(d => ({ id: d.id, ...d.data() })),
          managerLogs: mSnap.docs.map(d => ({ id: d.id, ...d.data() })),
          realResult: null,
          budgetResult: null
        };
        const preset = s.taxBudgetPreset || {};
        document.getElementById('v5r-target-sales').value = preset.targetSales || '';
        document.getElementById('v5r-target-margin').value = preset.targetMargin || 15;
        api.setReportPreset('month');
      } catch (e) {
        document.getElementById('v5r-real-kpis').innerHTML = `<div class="col-span-4 text-crimsonAcc text-center py-3">Load error: ${esc(e.message)}</div>`;
      }
    },

    setReportPreset(preset) {
      const now = new Date();
      let from = '', to = todayISO();
      if (preset === 'month') {
        from = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      } else if (preset === 'last_month') {
        const d1 = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const d2 = new Date(now.getFullYear(), now.getMonth(), 0);
        from = `${d1.getFullYear()}-${String(d1.getMonth() + 1).padStart(2, '0')}-01`;
        to = `${d2.getFullYear()}-${String(d2.getMonth() + 1).padStart(2, '0')}-${String(d2.getDate()).padStart(2, '0')}`;
      } else if (preset === 'fy') {
        const fyStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
        from = `${fyStartYear}-04-01`;
        to = `${fyStartYear + 1}-03-31`;
      } else {
        from = '2020-01-01';
      }
      document.getElementById('v5r-from').value = from;
      document.getElementById('v5r-to').value = to;
      api.computeReports();
    },

    setBudgetPct(pct) {
      if (!reportCache.realResult) return;
      const val = Math.round((reportCache.realResult.netSales * pct) / 100 / 1000) * 1000;
      document.getElementById('v5r-target-sales').value = Math.max(0, val);
      api.computeReports();
    },

    computeReports() {
      const fromStr = document.getElementById('v5r-from').value || '2020-01-01';
      const toStr = document.getElementById('v5r-to').value || todayISO();
      const fromTs = new Date(fromStr + 'T00:00:00').getTime();
      const toTs = new Date(toStr + 'T23:59:59').getTime();

      const pBills = reportCache.bills.filter(b => (b.createdAt || 0) >= fromTs && (b.createdAt || 0) <= toTs);
      const pExpenses = reportCache.transactions.filter(t => t.type === 'expense' && (t.createdAt || 0) >= fromTs && (t.createdAt || 0) <= toTs);

      // 1. REAL METRICS
      const realSales = pBills.reduce((s, b) => s + Number(b.total || 0), 0);
      const realCOGS = pBills.reduce((s, b) => s + Number(b.totalCost || 0), 0);
      const realGP = realSales - realCOGS;
      const realOpEx = pExpenses.filter(e => e.category !== 'Stock Purchase').reduce((s, e) => s + Number(e.amount || 0), 0);
      const realNP = realGP - realOpEx;
      reportCache.realResult = {
        fromStr, toStr, bills: pBills, expenses: pExpenses.filter(e => e.category !== 'Stock Purchase'),
        netSales: realSales, cogs: realCOGS, grossProfit: realGP, opEx: realOpEx, netProfit: realNP
      };

      const fmtS = B().fmtShortRs;
      document.getElementById('v5r-real-kpis').innerHTML = `
        <div class="bg-card border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Actual Sales (${pBills.length})</p><p class="text-xs font-extrabold text-white mt-0.5">${fmtS(realSales)}</p></div>
        <div class="bg-card border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Actual Purchases/COGS</p><p class="text-xs font-extrabold text-gray-200 mt-0.5">${fmtS(realCOGS)}</p></div>
        <div class="bg-card border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Operating Expenses</p><p class="text-xs font-extrabold text-crimsonAcc mt-0.5">${fmtS(realOpEx)}</p></div>
        <div class="bg-card border border-emeraldAcc/40 rounded-xl p-2.5"><p class="text-[9.5px] text-emeraldAcc font-bold">Actual Net Profit</p><p class="text-xs font-extrabold text-emeraldAcc mt-0.5">${fmtS(realNP)}</p></div>
      `;

      // 2. BUDGET-CALIBRATED SUBSET ENGINE (Audit-Consistent Whole-Bill Selection)
      const targetSalesInp = Number(document.getElementById('v5r-target-sales').value || 0);
      const targetSales = targetSalesInp > 0 ? Math.min(realSales, targetSalesInp) : Math.round(realSales * 0.5);
      const maxMarginPct = Math.max(1, Math.min(80, Number(document.getElementById('v5r-target-margin').value || 15)));
      const reseq = document.getElementById('v5r-reseq').checked;
      const prioInv = document.getElementById('v5r-prioritize-inv').checked;

      const selected = [];
      const remaining = [];
      let runningSales = 0;

      // Pass 1: Lock priority bills (from formal invoices / bank ref)
      pBills.forEach(b => {
        const isPriority = prioInv && (String(b.customRef || '').toLowerCase().includes('inv') || String(b.customRef || '').toLowerCase().includes('bank'));
        if (isPriority) {
          selected.push({ ...b });
          runningSales += Number(b.total || 0);
        } else {
          remaining.push({ ...b });
        }
      });

      // Pass 2: Evenly distributed deterministic selection across all dates to hit targetSales naturally
      if (runningSales < targetSales && remaining.length > 0) {
        const needed = targetSales - runningSales;
        const remTotal = remaining.reduce((s, b) => s + Number(b.total || 0), 0);
        const ratio = remTotal > 0 ? Math.min(1, needed / remTotal) : 0;
        let acc = 0;
        for (let i = 0; i < remaining.length; i++) {
          acc += ratio;
          if (acc >= 1 && (runningSales + Number(remaining[i].total || 0) <= targetSales * 1.03 || selected.length === 0)) {
            selected.push({ ...remaining[i] });
            runningSales += Number(remaining[i].total || 0);
            acc -= 1;
          }
        }
      }

      selected.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      const prefix = (reportCache.shop?.billPrefix || 'AX').toUpperCase();
      const displayBills = selected.map((b, idx) => ({
        ...b,
        displayBillNo: reseq ? `${prefix}-${1001 + idx}` : b.billNo
      }));

      const bSales = displayBills.reduce((s, b) => s + Number(b.total || 0), 0);
      const bCOGS = displayBills.reduce((s, b) => s + Number(b.totalCost || 0), 0);
      const bGP = Math.max(0, bSales - bCOGS);

      // Align operating expenses naturally so Net Profit stays <= maxMarginPct
      const scaleFactor = realSales > 0 ? (bSales / realSales) : 1;
      const baseOpEx = Math.round(realOpEx * Math.max(0.5, scaleFactor));
      const maxAllowedNP = Math.round((bSales * maxMarginPct) / 100);
      let bOpEx = baseOpEx;
      let extraAdminOpEx = 0;
      if (bGP - bOpEx > maxAllowedNP) {
        extraAdminOpEx = Math.max(0, (bGP - bOpEx) - maxAllowedNP);
        bOpEx = bGP - maxAllowedNP;
      }
      const bNP = bGP - bOpEx;
      const bMarginPct = bSales > 0 ? ((bNP / bSales) * 100).toFixed(1) : '0.0';

      reportCache.budgetResult = {
        fromStr, toStr, bills: displayBills,
        netSales: bSales, cogs: bCOGS, grossProfit: bGP, opEx: bOpEx, extraAdminOpEx,
        netProfit: bNP, marginPct: bMarginPct
      };

      document.getElementById('v5r-budget-kpis').innerHTML = `
        <div class="bg-card border border-gold/30 rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Calibrated Sales (${displayBills.length})</p><p class="text-xs font-extrabold text-goldBright mt-0.5">${fmtS(bSales)}</p></div>
        <div class="bg-card border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Aligned Purchases/COGS</p><p class="text-xs font-extrabold text-gray-200 mt-0.5">${fmtS(bCOGS)}</p></div>
        <div class="bg-card border border-borderDark rounded-xl p-2.5"><p class="text-[9.5px] text-gray-400">Allocated Expenses</p><p class="text-xs font-extrabold text-crimsonAcc mt-0.5">${fmtS(bOpEx)}</p></div>
        <div class="bg-card border border-emeraldAcc/40 rounded-xl p-2.5"><p class="text-[9.5px] text-emeraldAcc font-bold">Net Profit (${bMarginPct}%)</p><p class="text-xs font-extrabold text-emeraldAcc mt-0.5">${fmtS(bNP)}</p></div>
      `;
    },

    async saveTaxPreset() {
      if (!activeShopId) return;
      const preset = {
        targetSales: Number(document.getElementById('v5r-target-sales').value || 0),
        targetMargin: Number(document.getElementById('v5r-target-margin').value || 15),
        updatedAt: Date.now()
      };
      await getDb().collection('aurex_vault').doc(activeShopId).update({ taxBudgetPreset: preset });
      B().showToast('Shop Tax Budget Preset saved!');
    },

    printReport(mode) {
      const r = mode === 'budget' ? reportCache.budgetResult : reportCache.realResult;
      const s = reportCache.shop || {};
      if (!r) return;
      const fmt = B().fmtRs;

      // Group monthly summary
      const byMonth = {};
      r.bills.forEach(b => {
        const d = new Date(b.createdAt || Date.now());
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        if (!byMonth[key]) byMonth[key] = { count: 0, sales: 0, cogs: 0 };
        byMonth[key].count++;
        byMonth[key].sales += Number(b.total || 0);
        byMonth[key].cogs += Number(b.totalCost || 0);
      });
      const mRows = Object.entries(byMonth).sort().map(([m, v]) => `
        <tr>
          <td style="border:1px solid #cbd5e1;padding:6px;">${m}</td>
          <td style="border:1px solid #cbd5e1;padding:6px;text-align:center;">${v.count}</td>
          <td style="border:1px solid #cbd5e1;padding:6px;text-align:right;">${fmt(v.sales)}</td>
          <td style="border:1px solid #cbd5e1;padding:6px;text-align:right;">${fmt(v.cogs)}</td>
          <td style="border:1px solid #cbd5e1;padding:6px;text-align:right;font-weight:700;">${fmt(v.sales - v.cogs)}</td>
        </tr>`).join('');

      const title = mode === 'budget' ? 'STATEMENT OF PROFIT OR LOSS & TRADING ACCOUNT' : 'INTERNAL MANAGEMENT REPORT (ACTUAL FIGURES)';
      const area = document.getElementById('v5-print-area');
      area.innerHTML = `
        <div style="max-width:760px;margin:0 auto;">
          <div style="display:flex;justify-content:space-between;border-bottom:2.5px solid #0f172a;padding-bottom:10px;margin-bottom:16px;">
            <div>
              <h1 style="font-size:20px;font-weight:900;margin:0;text-transform:uppercase;">${esc(s.shopName || activeShopId)}</h1>
              <p style="font-size:11px;color:#475569;margin:2px 0;">${esc(s.shopAddress || '')} ${s.ownerPhone ? '• Tel: ' + esc(s.ownerPhone) : ''}</p>
            </div>
            <div style="text-align:right;">
              <h2 style="font-size:13px;font-weight:800;margin:0;">${title}</h2>
              <p style="font-size:11px;color:#475569;margin:2px 0;">Period: <b>${r.fromStr}</b> to <b>${r.toStr}</b></p>
            </div>
          </div>

          <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:20px;">
            <tr style="background:#f8fafc;">
              <td style="border:1px solid #cbd5e1;padding:8px;font-weight:700;">Revenue / Net Sales (${r.bills.length} Invoices)</td>
              <td style="border:1px solid #cbd5e1;padding:8px;text-align:right;font-weight:800;">${fmt(r.netSales)}</td>
            </tr>
            <tr>
              <td style="border:1px solid #cbd5e1;padding:8px;">Less: Cost of Goods Sold (Purchases)</td>
              <td style="border:1px solid #cbd5e1;padding:8px;text-align:right;">(${fmt(r.cogs)})</td>
            </tr>
            <tr style="background:#f1f5f9;">
              <td style="border:1px solid #cbd5e1;padding:8px;font-weight:800;">Gross Profit</td>
              <td style="border:1px solid #cbd5e1;padding:8px;text-align:right;font-weight:800;">${fmt(r.grossProfit)}</td>
            </tr>
            <tr>
              <td style="border:1px solid #cbd5e1;padding:8px;">Less: Operating &amp; Administrative Expenses</td>
              <td style="border:1px solid #cbd5e1;padding:8px;text-align:right;">(${fmt(r.opEx)})</td>
            </tr>
            <tr style="background:#0f172a;color:#ffffff;">
              <td style="border:1px solid #0f172a;padding:10px;font-weight:900;font-size:13px;">NET PROFIT FOR THE PERIOD</td>
              <td style="border:1px solid #0f172a;padding:10px;text-align:right;font-weight:900;font-size:13px;">${fmt(r.netProfit)}</td>
            </tr>
          </table>

          <h3 style="font-size:12px;font-weight:800;text-transform:uppercase;margin:0 0 8px 0;">Monthly Trading Breakdown</h3>
          <table style="width:100%;border-collapse:collapse;font-size:11px;margin-bottom:24px;">
            <thead>
              <tr style="background:#f1f5f9;">
                <th style="border:1px solid #cbd5e1;padding:6px;text-align:left;">Month</th>
                <th style="border:1px solid #cbd5e1;padding:6px;text-align:center;">Bills</th>
                <th style="border:1px solid #cbd5e1;padding:6px;text-align:right;">Net Sales</th>
                <th style="border:1px solid #cbd5e1;padding:6px;text-align:right;">Purchases / COGS</th>
                <th style="border:1px solid #cbd5e1;padding:6px;text-align:right;">Gross Profit</th>
              </tr>
            </thead>
            <tbody>${mRows || '<tr><td colspan="5" style="padding:10px;text-align:center;border:1px solid #cbd5e1;">No sales in selected period</td></tr>'}</tbody>
          </table>

          ${(() => {
            const prods = reportCache.products || [];
            const custs = (reportCache.customers || []).filter(c => Number(c.balance || 0) > 0);
            const loans = (reportCache.bizLoans || []).filter(l => Number(l.remainingBalance || 0) > 0.5);
            const stockCost = prods.reduce((sum, p) => sum + Number(p.costPrice || 0) * Number(p.stock || 0), 0);
            const stockRetail = prods.reduce((sum, p) => sum + Number(p.sellingPrice || 0) * Number(p.stock || 0), 0);
            const totalAR = custs.reduce((sum, c) => sum + Number(c.balance || 0), 0);
            const totalLoan = loans.reduce((sum, l) => sum + Number(l.remainingBalance || 0), 0);
            const voidCnt = (reportCache.allBills || []).filter(b => b.status === 'Voided').length;
            const revCnt = (reportCache.allBills || []).filter(b => b.isRevised).length;
            const logCnt = (reportCache.managerLogs || []).length;
            return `
              <h3 style="font-size:12px;font-weight:800;text-transform:uppercase;margin:14px 0 8px 0;">Balance Sheet &amp; Audit Position Snapshot (As of ${todayISO()})</h3>
              <table style="width:100%;border-collapse:collapse;font-size:11px;margin-bottom:20px;">
                <tr>
                  <td style="border:1px solid #cbd5e1;padding:7px;"><b>Closing Inventory (Cost Value)</b><br/><span style="font-size:10px;color:#64748b;">${prods.length} SKUs • Retail: ${fmt(stockRetail)}</span></td>
                  <td style="border:1px solid #cbd5e1;padding:7px;text-align:right;font-weight:800;">${fmt(stockCost)}</td>
                </tr>
                <tr>
                  <td style="border:1px solid #cbd5e1;padding:7px;"><b>Accounts Receivable (Customer Credit)</b><br/><span style="font-size:10px;color:#64748b;">${custs.length} debtor account(s)</span></td>
                  <td style="border:1px solid #cbd5e1;padding:7px;text-align:right;font-weight:800;">${fmt(totalAR)}</td>
                </tr>
                <tr>
                  <td style="border:1px solid #cbd5e1;padding:7px;"><b>Business Loans &amp; Leasing Liabilities</b><br/><span style="font-size:10px;color:#64748b;">${loans.length} active facility(s)</span></td>
                  <td style="border:1px solid #cbd5e1;padding:7px;text-align:right;font-weight:800;">${fmt(totalLoan)}</td>
                </tr>
                <tr style="background:#f8fafc;">
                  <td style="border:1px solid #cbd5e1;padding:7px;"><b>Internal Control &amp; Audit Compliance</b></td>
                  <td style="border:1px solid #cbd5e1;padding:7px;text-align:right;">Voids: <b>${voidCnt}</b> | Revised: <b>${revCnt}</b> | Security Logs: <b>${logCnt}</b></td>
                </tr>
              </table>`;
          })()}

          <div style="display:flex;justify-content:space-between;margin-top:34px;font-size:11px;">
            <div style="width:42%;border-top:1px solid #334155;padding-top:6px;text-align:center;">Proprietor / Director Signature &amp; Stamp</div>
            <div style="width:42%;border-top:1px solid #334155;padding-top:6px;text-align:center;">Auditor Verification • Date: ${todayISO()}</div>
          </div>
        </div>
      `;
      window.print();
    },

    exportReportCSV(mode) {
      const r = mode === 'budget' ? reportCache.budgetResult : reportCache.realResult;
      const s = reportCache.shop || {};
      if (!r) return;
      const rows = [
        [mode === 'budget' ? 'TRADING & TAX LEDGER' : 'ACTUAL BUSINESS LEDGER', s.shopName || activeShopId],
        ['Period', `${r.fromStr} to ${r.toStr}`],
        ['Net Sales', r.netSales.toFixed(2), 'Purchases/COGS', r.cogs.toFixed(2), 'Operating Expenses', r.opEx.toFixed(2), 'Net Profit', r.netProfit.toFixed(2)],
        [],
        ['DATE', 'BILL NO', 'CUSTOMER', 'STATUS', 'NET SALES (Rs.)', 'COST / PURCHASES (Rs.)', 'GROSS PROFIT (Rs.)'],
        ...r.bills.map(b => {
          const dt = new Date(b.createdAt || Date.now()).toISOString().slice(0, 10);
          const tot = Number(b.total || 0);
          const cost = Number(b.totalCost || 0);
          return [dt, b.displayBillNo || b.billNo, `"${String(b.customerName || 'Walk-in').replace(/"/g, '""')}"`, b.status || 'Paid', tot.toFixed(2), cost.toFixed(2), (tot - cost).toFixed(2)];
        })
      ];
      const blob = new Blob([rows.map(x => x.join(',')).join('\n')], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `Aurex_${mode === 'budget' ? 'TaxAudit' : 'Actual'}_${activeShopId}_${r.fromStr}_to_${r.toStr}.csv`;
      a.click();
      B().showToast(`${mode === 'budget' ? 'Tax/Audit' : 'Actual'} CSV exported!`);
    }
  };

  window.AurexAdminV5 = api;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(() => api.init(), 150));
  } else {
    setTimeout(() => api.init(), 150);
  }
})();
