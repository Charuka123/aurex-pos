======================================================================
AUREX POS v6.1 — BALOON.LK PRO STOREFRONT (DUAL DARK / LIGHT EDITION)
======================================================================

WHAT'S NEW IN v6.1:
1) Baloon.LK / WoodMart-Level Pro Storefront (aurex-cloud-worker.js):
   - MANDATORY Customer Dark / Light Mode Toggle (🌙 / ☀️) in header (auto-saved!)
   - Top Utility Bar + Sticky Header with Brand, Live Search Pill, Wishlist, Compare & Cart Total
   - Full Horizontal Menu Bar: HOME | FLASH DEALS | WISHLIST | COMPARE | WARRANTY | ABOUT | CONTACT | TRACK
   - Grid / List View Switcher + Min/Max Price Filter + On Sale / In Stock Filters + Sorting
   - Side-by-Side Product Compare Modal (up to 3 items!)
   - Slide-Over Mini Cart Drawer (Desktop) + Bottom Sheet (Mobile) + Free Delivery Progress Bar
   - Optional "or 3 × Rs. XXX Easy Pay" line on cards (toggleable in My Web)
   - Rich Multi-Column Store Footer with About Us, Warranty, Contact, Google Maps & Bank Transfer
   - 0-Second Live POS Stock Hydrator (/api/store-live)

2) Kept 100% of All Previous Systems:
   - Client Self-Managed "My Web" Studio + Automatic POS -> Webpage Stock Sync
   - Cloudinary 1-Tap Product, Logo & Hero Banner Uploads
   - Incoming Online Order Chime + Live Stock Verification Popup
   - Gemini AI Studio, 10 Audit Reports, A4 Invoices, Custom RBAC Users & Dual Tax Reports

DEPLOY STEPS:
1) GITHUB PAGES: Upload/replace all HTML & JS files from this ZIP.
2) CLOUDFLARE WORKER (aurex-pos): Paste aurex-cloud-worker.js (v6.1) -> Deploy.
3) FIREBASE FIRESTORE RULES: Paste firestore-rules-v5.txt -> Publish (if not already done).
======================================================================
