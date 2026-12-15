// Shared by login.html and signup.html
const params = new URLSearchParams(location.search);
const ROLE = params.get('role') === 'seller' ? 'seller' : 'buyer';
const OTHER = ROLE === 'seller' ? 'buyer' : 'seller';
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const ROLE_ICON = { buyer: 'fa-bag-shopping', seller: 'fa-store' };
const DEPTS = [['CSE', 'Computer Science'], ['ECE', 'Electronics & Communication'], ['EEE', 'Electrical & Electronics'],
               ['ME', 'Mechanical'], ['CV', 'Civil'], ['BT', 'Biotechnology'], ['Other', 'Other']];

const EMAIL_RE = /^[^\s@]+@kletech\.ac\.in$/i;
const USN_RE = /^[A-Z0-9]{10,12}$/;
const UPI_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;

const $ = id => document.getElementById(id);
const dest = role => role === 'seller' ? 'market.html?view=seller' : 'market.html';
const showError = msg => { $('formError').textContent = msg || ''; };

async function api(path, method = 'GET', body = null) {
    const headers = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('swapx_token');
    if (token) headers['Authorization'] = 'Bearer ' + token;
    let res;
    try {
        res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : null });
    } catch {
        throw new Error('Cannot reach the server. Is it running?');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
}

function setRoleHeader() {
    $('roleIcon').className = 'fa-solid ' + ROLE_ICON[ROLE];
}

// ---------------- LOGIN PAGE ----------------
function initLogin() {
    setRoleHeader();
    $('roleTitle').textContent = cap(ROLE) + ' login';
    $('signupLink').href = 'signup.html?role=' + ROLE;
    $('signupLink').textContent = 'Create a ' + ROLE + ' account';
    $('otherLink').href = 'login.html?role=' + OTHER;
    $('otherLink').textContent = 'Switch to ' + OTHER + ' login';
    ['loginUsn', 'loginPass'].forEach(id =>
        $(id).addEventListener('keydown', e => { if (e.key === 'Enter') handleLogin(); }));
}

async function handleLogin() {
    showError('');
    const usn = $('loginUsn').value.trim().toUpperCase();
    const password = $('loginPass').value;
    if (!usn || !password) return showError('Enter your USN and password.');

    const btn = $('loginBtn');
    btn.disabled = true;
    try {
        const d = await api('/api/login', 'POST', { role: ROLE, usn, password });
        localStorage.setItem('swapx_token', d.token);
        // right password but no account in this role yet -> signup page for that role
        location.href = d.hasRole ? dest(ROLE) : 'signup.html?role=' + ROLE;
    } catch (e) {
        showError(e.message);
        btn.disabled = false;
    }
}

// ---------------- SIGNUP PAGE ----------------
let upgradeMode = false;

async function initSignup() {
    setRoleHeader();
    $('roleTitle').textContent = 'Create ' + ROLE + ' account';
    $('loginLink').href = 'login.html?role=' + ROLE;

    for (let i = 1; i <= 8; i++) $('regSem').add(new Option('Semester ' + i, i));
    DEPTS.forEach(([v, label]) => $('regDept').add(new Option(v + ' – ' + label, v)));
    $('regDob').max = new Date().toISOString().slice(0, 10);
    if (ROLE === 'seller') $('upiGroup').style.display = 'block';

    // already logged in? then this is "add the other role" mode
    if (localStorage.getItem('swapx_token')) {
        try {
            const { user } = await api('/api/me');
            const has = ROLE === 'seller' ? user.isSeller : user.isBuyer;
            if (has) { location.href = dest(ROLE); return; }
            enterUpgradeMode(user);
        } catch {
            localStorage.removeItem('swapx_token');
        }
    }
    $('signupForm').style.display = 'block';
}

function enterUpgradeMode(user) {
    upgradeMode = true;
    $('roleTitle').textContent = 'Add ' + ROLE + ' account';
    $('fullFields').style.display = 'none';
    $('passFields').style.display = 'none';
    $('upgradeInfo').style.display = 'block';
    $('upgradeText').textContent = 'Logged in as ' + user.name + ' (' + user.usn + '). Your details and password stay the same – '
        + (ROLE === 'seller' ? 'just add your UPI ID to start selling.' : 'confirm to start buying.');
    $('signupBtn').textContent = 'Add ' + ROLE + ' account';
    $('loginLink').parentElement.style.display = 'none';
}

function notYou() {
    localStorage.removeItem('swapx_token');
    location.reload();
}

async function handleSignup() {
    showError('');
    const btn = $('signupBtn');

    if (upgradeMode) {
        const upi = $('regUpi').value.trim();
        if (ROLE === 'seller' && !UPI_RE.test(upi)) return showError('Enter a valid UPI ID (like name@bank).');
        btn.disabled = true;
        try {
            await api('/api/add-role', 'POST', { role: ROLE, upi_id: upi });
            location.href = dest(ROLE);
        } catch (e) { showError(e.message); btn.disabled = false; }
        return;
    }

    const b = {
        role: ROLE,
        email: $('regEmail').value.trim(),
        name: $('regName').value.trim(),
        usn: $('regUsn').value.trim().toUpperCase(),
        semester: $('regSem').value,
        dept: $('regDept').value,
        dob: $('regDob').value,
        password: $('regPass').value,
        upi_id: $('regUpi').value.trim()
    };

    if (!EMAIL_RE.test(b.email)) return showError('Use your college email ending in @kletech.ac.in');
    if (!b.name) return showError('Enter your full name.');
    if (!USN_RE.test(b.usn)) return showError('Enter a valid USN (10-12 letters/digits).');
    if (!b.semester) return showError('Select your semester.');
    if (!b.dept) return showError('Select your department.');
    if (!b.dob) return showError('Enter your date of birth.');
    if (ROLE === 'seller' && !UPI_RE.test(b.upi_id)) return showError('Enter a valid UPI ID (like name@bank).');
    if (b.password.length < 8) return showError('Password must be at least 8 characters.');
    if (b.password !== $('regPass2').value) return showError('Passwords do not match.');

    btn.disabled = true;
    try {
        const d = await api('/api/signup', 'POST', b);
        localStorage.setItem('swapx_token', d.token);
        location.href = dest(ROLE);
    } catch (e) { showError(e.message); btn.disabled = false; }
}
