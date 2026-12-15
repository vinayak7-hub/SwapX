// --- DATA INIT ---


// MEMORY RESET: CHANGED STORAGE KEYS TO 'swapx_v1'
let products = JSON.parse(localStorage.getItem('swapx_v1_prods') || '[]') || [];
if (!Array.isArray(products)) {
    products = [];
}
let orders = JSON.parse(localStorage.getItem('swapx_v1_orders')) || [];
let user = null; // comes from the server (/api/me), not localStorage
let chatHistory = JSON.parse(localStorage.getItem('swapx_v1_chats')) || {};

let currentProduct = null;
let currentViewId = 'marketView';

function saveData() {
    localStorage.setItem('swapx_v1_prods', JSON.stringify(products));
    localStorage.setItem('swapx_v1_orders', JSON.stringify(orders));
    localStorage.setItem('swapx_v1_chats', JSON.stringify(chatHistory));
}

// --- API HELPER ---
async function api(path, method = 'GET', body = null) {
    const headers = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('swapx_token');
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : null });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
}

// --- APP STATE ---
window.onload = async () => {
    // must be logged in (server validates the token) or we go back to the landing page
    try {
        user = (await api('/api/me')).user;
    } catch (e) {
        localStorage.removeItem('swapx_token');
        location.href = 'index.html';
        return;
    }
    updateProfileUI();
    document.getElementById('mainNav').style.display = 'flex';
    const wantsSeller = new URLSearchParams(location.search).get('view') === 'seller';
    if (wantsSeller && user.isSeller) switchView('sellerView');
    else if (user.isBuyer) switchView('marketView');
    else switchView('sellerView');
};

function updateProfileUI() {
    document.getElementById('profileName').innerText = user.name;
    const roles = [user.isBuyer ? 'Buyer' : '', user.isSeller ? 'Seller' : ''].filter(Boolean).join(' · ');
    document.getElementById('profileStatus').innerText = user.usn + ' • ' + roles;
}

function switchView(id) {
    document.querySelectorAll('.view-section').forEach(el => el.classList.remove('active'));
    document.getElementById(id).classList.add('active');
    window.scrollTo(0,0);
    currentViewId = id;
    if(id === 'marketView') renderGrid('All');
    if(id === 'profileView') renderOrders();
    if(id === 'sellerView') renderSeller();
}

// Seller Hub: has seller account -> open it. Otherwise -> seller signup page (adds seller role to same account).
function attemptOpenSeller() {
    if (user.isSeller) switchView('sellerView');
    else location.href = 'signup.html?role=seller';
}

// Marketplace: has buyer account -> open it. Otherwise -> buyer signup page.
function switchToBuyer() {
    if (user.isBuyer) switchView('marketView');
    else location.href = 'signup.html?role=buyer';
}

function goHome() { if (user && !user.isBuyer) return switchToBuyer(); switchView('marketView'); }
function toggleTheme() { document.body.classList.toggle('dark-mode'); }
function logout() { localStorage.removeItem('swapx_token'); location.href = 'index.html'; }

// --- MARKET ---
function renderGrid(cat) {
    const grid = document.getElementById('productGrid');
    grid.innerHTML = "";
    const activeProducts = products.filter(p => p.status !== 'Sold');
    const items = cat === 'All' ? activeProducts : activeProducts.filter(p => p.category === cat);

    items.forEach(p => {
        grid.innerHTML += `
        <div class="card" onclick="openProduct(${p.id})">
            <img src="${p.image}" class="card-img">
            <div class="verified-badge"><i class="fa-solid fa-check"></i> Verified</div>
            <div style="padding:15px;">
                <h4>${p.title}</h4>
                <div class="price-tag">₹${p.price}</div>
            </div>
        </div>`;
    });
}

function handleSearch() {
    const query = document.getElementById('searchInput').value.toLowerCase();
    const grid = document.getElementById('productGrid');
    const results = products.filter(p =>
        p.status !== 'Sold' && (
        p.title.toLowerCase().includes(query) ||
        p.category.toLowerCase().includes(query) ||
        p.desc.toLowerCase().includes(query))
    );

    grid.innerHTML = "";
    if(results.length === 0) {
        grid.innerHTML = `
            <div class="empty-state">
                <i class="fa-solid fa-ghost"></i>
                <p>No items found for "${query}"</p>
                <button class="btn btn-outline btn-auto" style="margin-top:14px;" onclick="renderGrid('All'); document.getElementById('searchInput').value=''">Clear search</button>
            </div>
        `;
        return;
    }
    results.forEach(p => {
        grid.innerHTML += `
        <div class="card" onclick="openProduct(${p.id})">
            <img src="${p.image}" class="card-img">
            <div class="verified-badge"><i class="fa-solid fa-check"></i> Verified</div>
            <div style="padding:15px;">
                <h4>${p.title}</h4>
                <div class="price-tag">₹${p.price}</div>
            </div>
        </div>`;
    });
}

function openProduct(id) {
    currentProduct = products.find(p => p.id === id);
    document.getElementById('detailImg').src = currentProduct.image;
    document.getElementById('detailTitle').innerText = currentProduct.title;
    document.getElementById('detailPrice').innerText = "₹" + currentProduct.price;
    document.getElementById('detailDesc').innerText = currentProduct.desc;
    switchView('detailsView');
}

// --- PAYMENT ---
function goToPayment() {
    document.getElementById('payAmount').innerText = "₹" + currentProduct.price;
    document.getElementById('qrCodeImg').src = `https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=upi://pay?pa=campusstore@upi&pn=Store&am=${currentProduct.price}`;
    switchView('paymentView');
}

let paymentMethod = 'upi';
function togglePaymentMethod(method) {
    paymentMethod = method;
    document.querySelectorAll('.pay-opt').forEach(el => el.classList.remove('active'));
    document.getElementById('upiSection').style.display='none';
    document.getElementById('cardSection').style.display='none';
    document.getElementById('codSection').style.display='none';

    if(method === 'upi') {
        document.getElementById('optUpi').classList.add('active');
        document.getElementById('upiSection').style.display='block';
    } else if (method === 'card') {
        document.getElementById('optCard').classList.add('active');
        document.getElementById('cardSection').style.display='block';
    } else {
        document.getElementById('optCod').classList.add('active');
        document.getElementById('codSection').style.display='block';
    }
}

function processPayment() {
    orders.unshift({
        id: Date.now(),
        title: currentProduct.title,
        price: currentProduct.price,
        status: 'Held',
        method: paymentMethod.toUpperCase()
    });
    saveData();
    alert(`Order Placed! Funds held in Escrow.`);
    switchView('profileView');
}

// --- ORDERS ---
function renderOrders() {
    const list = document.getElementById('ordersList');
    list.innerHTML = "";
    if(orders.length === 0) list.innerHTML = "<p>No orders yet.</p>";
    orders.forEach((o, i) => {
        let badge = o.status === 'Held' ? `<span style="background:#fff7ed; color:#c2410c; padding:4px 8px; border-radius:10px; font-weight:bold;">🔒 Held</span>` : `<span style="background:#ecfdf5; color:#047857; padding:4px 8px; border-radius:10px; font-weight:bold;">✅ Paid</span>`;
        let action = o.status === 'Held' ? `<button class="btn btn-primary btn-auto" style="padding:7px 12px; font-size:0.8rem;" onclick="confirmReceived(${i})">Confirm Received</button>` : '';
        list.innerHTML += `
        <div class="order-item">
            <div>
                <strong>${o.title}</strong>
                <div style="font-size:0.8rem; color:var(--ink-soft);">ID: ${o.id} • ₹${o.price} (${o.method})</div>
                <div style="margin-top:5px;">${badge}</div>
            </div>
            <div>${action}</div>
        </div>`;
    });
}

function confirmReceived(index) {
    if(confirm("Release funds to seller?")) {
        orders[index].status = 'Paid';
        saveData(); renderOrders();
        alert("Funds Released!");
    }
}

function trackOrder() {
    const id = document.getElementById('trackInput').value;
    const order = orders.find(o => o.id == id);
    const res = document.getElementById('trackResult');
    if(order) {
        document.getElementById('trackTitle').innerText = order.title;
        document.getElementById('trackStatusVal').innerText = order.status;
        res.style.display = 'block';
    } else {
        alert("Order ID not found.");
        res.style.display = 'none';
    }
}

// --- SELLER & STRICT UPLOAD LOGIC ---
function openSellModal() { document.getElementById('sellModal').style.display = 'flex'; }

function previewImage(input) {
    const preview = document.getElementById('sellImgPreview');
    const err = document.getElementById('sellError');
    if (input.files && input.files[0]) {
        const reader = new FileReader();
        reader.onload = function (e) {
            preview.innerHTML = `<img src="${e.target.result}" style="width:100%; height:100%; object-fit:cover;">`;
            err.style.display = 'none'; // Hide error
        }
        reader.readAsDataURL(input.files[0]);
    }
}

function generateAiDesc() {
    const t = document.getElementById('sellTitle').value;
    if(!t) return alert("Enter Title!");
    document.getElementById('sellDesc').value = "Writing a description...";
    setTimeout(() => {
        document.getElementById('sellDesc').value = `Selling my ${t}. Excellent condition. Perfect for students! Verified by SwapX.`;
    }, 1000);
}

function submitListing() {
    const t = document.getElementById('sellTitle').value;
    const pVal = document.getElementById('sellPrice').value;
    const cVal = document.getElementById('sellCat').value;
    const dVal = document.getElementById('sellDesc').value;
    const fileInput = document.getElementById('sellImgInput');
    const err = document.getElementById('sellError');

    // 1. STRICT VALIDATION
    if (!t || !pVal || !dVal) return alert("Please fill all details (Title, Price, Description).");
    if (!fileInput.files || !fileInput.files[0]) {
        err.style.display = 'block';
        return alert("You MUST upload an image of the product to sell it.");
    }

    const reader = new FileReader();
    reader.onloadend = function() {
        const p = {
            id: Date.now(),
            title: t,
            price: pVal,
            category: cVal,
            desc: dVal,
            image: reader.result, // Save real image
            isMine: true,
            status: 'Active'
        };
        products.unshift(p);
        saveData();
        document.getElementById('sellModal').style.display='none';
        switchView('sellerView');
    }
    reader.readAsDataURL(fileInput.files[0]);
}

function renderSeller() {
    const list = document.getElementById('inventoryList');
    list.innerHTML = "";
    const myItems = products.filter(p => p.isMine);
    const activeCount = myItems.filter(p => p.status !== 'Sold').length;
    document.getElementById('statActive').innerText = activeCount;
    const earn = orders.filter(o => o.status === 'Paid').reduce((acc, c) => acc + parseInt(c.price), 0);
    document.getElementById('statEarnings').innerText = "₹" + earn;

    myItems.forEach(p => {
        let controls = '';
        if(p.status === 'Sold') {
            controls = `<div style="color:var(--forest); font-weight:bold; font-size:0.9rem;">Sold Out</div>`;
        } else {
            controls = `
            <div style="display:flex; gap:7px;">
                <button class="btn btn-success btn-auto" style="padding:7px 12px; font-size:0.8rem;" onclick="markAsSold(${p.id})">Mark Sold</button>
                <button class="btn btn-danger btn-auto" style="padding:7px 12px; font-size:0.8rem;" onclick="deleteItem(${p.id})"><i class="fa-solid fa-trash"></i></button>
            </div>`;
        }
        list.innerHTML += `<div class="order-item"><div><strong>${p.title}</strong><br>₹${p.price}</div>${controls}</div>`;
    });
}

function markAsSold(id) {
    if(confirm("Mark as Sold?")) {
        const p = products.find(p => p.id === id);
        if(p) { p.status = 'Sold'; saveData(); renderSeller(); }
    }
}
function deleteItem(id) {
    if(confirm("Delete Listing?")) { products = products.filter(p => p.id !== id); saveData(); renderSeller(); }
}

// --- SELLER CHAT ---
function openSellerChat() {
    if (!currentProduct) return;
    const chatHeader = document.querySelector('#sellerWindow .chat-header span');
    chatHeader.innerText = currentProduct.title.substring(0, 20) + "...";

    const chatId = 'prod_' + currentProduct.id;
    const messages = chatHistory[chatId] || [];

    const body = document.getElementById('sellerBody');
    body.innerHTML = "";

    if (messages.length === 0) {
        body.innerHTML = `<div class="msg human">Hi! Is this still available?</div>`;
    } else {
        messages.forEach(m => {
            body.innerHTML += `<div class="msg ${m.sender}">${m.text}</div>`;
        });
    }
    document.getElementById('sellerWindow').style.display = 'flex';
    body.scrollTop = body.scrollHeight;
}

function closeSellerChat() { document.getElementById('sellerWindow').style.display = 'none'; }
function handleSellerEnter(e) { if(e.key==='Enter') sendSellerMsg(); }

function sendSellerMsg() {
    const inp = document.getElementById('sellerInput');
    const txt = inp.value.trim();
    if (!txt) return;
    const chatId = 'prod_' + currentProduct.id;
    if (!chatHistory[chatId]) chatHistory[chatId] = [];
    chatHistory[chatId].push({ sender: 'user', text: txt });
    const body = document.getElementById('sellerBody');
    body.innerHTML += `<div class="msg user">${txt}</div>`;
    inp.value = "";
    body.scrollTop = body.scrollHeight;
    saveChats();

    setTimeout(() => {
        let reply = "Yes, it is available.";
        if (txt.includes("price")) reply = `The price is fixed at ₹${currentProduct.price}.`;
        chatHistory[chatId].push({ sender: 'human', text: reply });
        body.innerHTML += `<div class="msg human">${reply}</div>`;
        body.scrollTop = body.scrollHeight;
        saveChats();
    }, 1500);
}
function saveChats() { localStorage.setItem('swapx_v1_chats', JSON.stringify(chatHistory)); }
