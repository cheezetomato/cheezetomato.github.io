// Films. 화면 동작 (index.html에서 type=module로 불러옴)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-app.js";
import { getFirestore, collection, addDoc, getDocs, doc, updateDoc, deleteDoc } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js";
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js";

const firebaseConfig = {
    apiKey: "AIzaSyC1hcxeEpsGo-N75xyPxWb7RuTjspvpzNw",
    authDomain: "my-first-page-931dd.firebaseapp.com",
    projectId: "my-first-page-931dd",
    storageBucket: "my-first-page-931dd.firebasestorage.app",
    messagingSenderId: "905407958433",
    appId: "1:905407958433:web:e9ea7fa164807ad8ebcfe0"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const TMDB_API_KEY = 'e278ce0c0cebe5a0bc50bbb80474f592';

const COLLECTION = 'myMoviesGallery';
const ADMIN_UID = 'LjObLa6943Q1xyyVthX2aFA1zRQ2';
const IMG = 'https://image.tmdb.org/t/p/';
const pageSize = () => (matchMedia('(max-width: 768px)').matches ? 30 : 28);
// 터치 화면(폰): 흐리게 쓰는 배경 그림은 작은 크기로 받아 메모리를 아낌
const TOUCH = matchMedia('(hover: none)').matches || matchMedia('(max-width: 760px)').matches;
const NO_POSTER = "data:image/svg+xml;utf8," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='300' height='450'><rect width='100%' height='100%' fill='#1e1e23'/><text x='50%' y='50%' fill='#625d55' font-family='sans-serif' font-size='22' text-anchor='middle'>No Poster</text></svg>");

let docs = [];
const ADMIN_HINT_KEY = 'films-admin-hint';
let isAdmin = (() => { try { return localStorage.getItem(ADMIN_HINT_KEY) === '1'; } catch (e) { return false; } })();
let quietRender = false;
let dataReady = false;
let renderedKey = null;
let lastViewHash = '#/';
let detailFromApp = false;
let currentDetailId = null;
let heroIndex = 0;
let heroTotal = 0;
let form = { mode: 'log', id: null, pick: {} };
let rewatchId = null;
let rewatchEdit = null;
const tmdbCache = new Map();
// AI 취향 분석: GitHub Actions가 Gemini로 만들어 ai 브랜치에 올린 결과를 읽기만 한다 (키는 브라우저에 없음)
const AI_URL = 'https://raw.githubusercontent.com/cheezetomato/cheezetomato.github.io/ai/ai.json';
const AI_CACHE_KEY = 'films-ai-v1';
let ai = (() => { try { return JSON.parse(localStorage.getItem(AI_CACHE_KEY) || 'null'); } catch (e) { return null; } })();
// 객체 키 순서와 상관없이 같은 내용이면 같은 문자열
const stableJSON = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort().reduce((o, key) => { o[key] = x[key]; return o; }, {}) : x);

/* ---------- 공통 도우미 ---------- */
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const fmt = n => num(n).toFixed(1);
const norm = s => String(s ?? '').replace(/\s+/g, '').toLowerCase();
const today = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
const poster = (p, size = 'w300_and_h450_bestv2') => p ? `${IMG}${size}${p}` : NO_POSTER;
const avg = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
const enc = encodeURIComponent;
const recKey = r => `${r.media_type === 'tv' ? 'tv' : 'movie'}:${r.tmdb_id}`;
// 예상 별점: AI가 매긴 값이 없으면, 추천에서 담은 작품은 추천할 때 매긴 별점을 바로 쓴다
const predOf = m => {
    const p = ai?.predictions?.[m.id];
    if (p && num(p.rating) > 0) return p;
    if (!m.tmdb_id || !Array.isArray(ai?.recommendations)) return null;
    const r = ai.recommendations.find(r => r && recKey(r) === recKey(m));
    return r && num(r.rating) > 0 ? { rating: r.rating, reason: r.reason } : null;
};

const isWatchlist = m => m.status === 'watchlist';
const films = () => docs.filter(m => !isWatchlist(m));
const wishes = () => docs.filter(isWatchlist).sort((a, b) => String(b.addedDate || '').localeCompare(String(a.addedDate || '')));
const findDoc = id => docs.find(m => m.id === id);
const cleanMemo = m => String(m || '').replace(/#추천/g, '').trim();
const genresOf = m => { const g = [...new Set(String(m.genre || '').split(/[\/,]/).map(s => s.trim()).filter(Boolean))]; return g.length ? g : ['기타']; };
const directorsOf = m => String(m.director || '').split(/\s*[,&]\s*/).map(s => s.trim()).filter(d => d && d !== '-');

function viewingsOf(m) {
    const first = { date: m.watchDate || '', rating: num(m.originalRating ?? m.rating), memo: cleanMemo(m.memo), first: true };
    const again = (Array.isArray(m.rewatches) ? m.rewatches : []).map((r, i) => ({ date: r.date || '', rating: num(r.rating), memo: cleanMemo(r.memo), idx: i }));
    return [first, ...again].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}
const lastWatched = m => viewingsOf(m).reduce((d, v) => (v.date > d ? v.date : d), '');
const byRecent = (a, b) => lastWatched(b).localeCompare(lastWatched(a)) || String(a.title).localeCompare(String(b.title), 'ko');
const byRating = (a, b) => num(b.rating) - num(a.rating) || byRecent(a, b);

function groupBy(list, keysOf) {
    const map = new Map();
    list.forEach(m => keysOf(m).forEach(k => { if (!map.has(k)) map.set(k, []); map.get(k).push(m); }));
    return map;
}
function directorStats() {
    return [...groupBy(films(), directorsOf)].map(([name, list]) => ({ name, list: [...list].sort(byRating), count: list.length, avg: avg(list.map(m => num(m.rating))) }));
}
let toastTimer;
function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
function syncBodyLock() {
    const open = ['detail-modal', 'login-modal', 'movie-modal', 'rewatch-modal'].some(id => $(id).style.display === 'flex');
    document.body.classList.toggle('modal-open', open);
}
function showModal(id, on) { $(id).style.display = on ? 'flex' : 'none'; syncBodyLock(); }

/* ---------- 카드 · 섹션 ---------- */
function cardHTML(m, opts = {}) {
    const wish = isWatchlist(m);
    const pred = wish ? predOf(m) : null;
    const rating = wish ? (pred ? `예상 ★ ${fmt(pred.rating)}` : '') : `★ ${fmt(m.rating)}`;
    const times = viewingsOf(m).length;
    const memo = cleanMemo(m.memo);
    // 제목·별점은 포스터 아래 캡션에 늘 보이므로, 마우스를 올렸을 때는 캡션에 없는 것(한줄평, 보고 싶은 영화는 연도·감독)만 띄운다
    const overlay = wish ? esc([m.year, m.director].filter(Boolean).join(' · ')) : memo ? `"${esc(memo)}"` : '';
    return `<article class="movie-card">
        <a class="card-link" href="#/film/${enc(m.id)}" aria-label="${esc(m.title)}${wish ? (pred ? `, 예상 별점 ${fmt(pred.rating)}` : '') : `, 평점 ${fmt(m.rating)}`}">
            ${!wish && times > 1 ? `<span class="card-badge">${times}회</span>` : ''}
            ${wish && m.tmdb_id ? `<span class="card-ott" data-ott-card="${esc(m.id)}"></span>` : ''}
            <div class="poster-wrapper"><img src="${esc(poster(m.poster_path))}" alt="" class="tmdb-poster" loading="lazy"></div>
            ${overlay ? `<div class="poster-overlay"><div class="overlay-memo">${overlay}</div></div>` : ''}
        </a>
        ${isAdmin ? `<button type="button" class="edit-btn" data-edit="${esc(m.id)}" aria-label="${esc(m.title)} 수정"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg></button>` : ''}
        <div class="card-caption"><div class="card-caption-title">${esc(m.title || '제목 없음')}</div>${rating ? `<div class="card-caption-rate${pred ? ' predict' : ''}">${rating}</div>` : ''}</div>
        ${opts.hint ? `<div class="card-hint">${esc(opts.hint)}</div>` : ''}
    </article>`;
}

function carouselHTML(id, title, desc, list, more, render = m => cardHTML(m)) {
    if (!list || !list.length) return '';
    return `<section class="section view-section">
        <div class="section-header">
            <div><div class="section-title">${title}</div>${desc ? `<p class="section-desc">${esc(desc)}</p>` : ''}</div>
            <div class="section-actions">
                ${more ? `<a class="section-more" href="${esc(more)}">전체 보기</a>` : ''}
                <div class="carousel-indicator" data-ind="${id}" hidden></div>
            </div>
        </div>
        <div class="carousel-container">
            <button type="button" class="carousel-btn left" data-car="${id}" data-dir="-1" aria-label="이전" hidden>&#10094;</button>
            <div class="carousel-viewport" data-view="${id}"><div class="movie-grid">${list.map(render).join('')}</div></div>
            <button type="button" class="carousel-btn right" data-car="${id}" data-dir="1" aria-label="다음" hidden>&#10095;</button>
        </div>
    </section>`;
}

let carouselObservers = [];
function initCarousels() {
    carouselObservers.forEach(o => o.disconnect());
    carouselObservers = [];
    document.querySelectorAll('[data-view]').forEach(view => {
        const id = view.dataset.view;
        const ind = document.querySelector(`[data-ind="${id}"]`);
        const btns = document.querySelectorAll(`[data-car="${id}"]`);
        const update = () => {
            const overflow = view.scrollWidth - view.clientWidth > 4;
            btns.forEach(b => { b.hidden = !overflow; });
            if (ind) ind.hidden = !overflow;
            if (!overflow || !ind) return;
            const pages = Math.ceil(view.scrollWidth / view.clientWidth);
            const atEnd = view.scrollLeft >= view.scrollWidth - view.clientWidth - 6;
            const page = atEnd ? pages : Math.min(pages, Math.round(view.scrollLeft / view.clientWidth) + 1);
            ind.textContent = `${page} / ${pages}`;
        };
        view.addEventListener('scroll', update, { passive: true });
        const ro = new ResizeObserver(update);
        ro.observe(view);
        carouselObservers.push(ro);
        update();
    });
}
function moveCarousel(id, dir) {
    const view = document.querySelector(`[data-view="${id}"]`);
    if (!view) return;
    const card = view.querySelector('.movie-card');
    const step = card ? card.getBoundingClientRect().width + 16 : 176;
    const perPage = Math.max(1, Math.floor((view.clientWidth + 16) / step));
    const max = view.scrollWidth - view.clientWidth;
    let target = view.scrollLeft + dir * perPage * step;
    if (dir > 0 && view.scrollLeft >= max - 6) target = 0;
    if (dir < 0 && view.scrollLeft <= 6) target = max;
    view.scrollTo({ left: target });
}

function pagerHTML(base, params, page, totalPages) {
    if (totalPages <= 1) return '';
    let html = '<nav class="pagination" aria-label="페이지">';
    for (let i = 1; i <= totalPages; i++) {
        html += `<a class="page-btn ${i === page ? 'active' : ''}" href="${esc(hashOf(base, { ...params, p: i > 1 ? i : '' }))}">${i}</a>`;
    }
    return html + '</nav>';
}
function hashOf(base, params = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString();
    return `#/${base}${qs ? `?${qs}` : ''}`;
}
/* ---------- 휴대폰 전용 모양 ----------
   PC 화면을 줄이는 대신, 폰에서는 목록을 '포스터 + 큰 제목 + 정보' 줄로 보여 준다 (포스터 보기로 바꿀 수 있음) */
const PHONE_MQ = matchMedia('(max-width: 760px)');
const isPhone = () => PHONE_MQ.matches;
const LIST_KEY = 'films-phone-view';
let phoneList = (() => { try { return localStorage.getItem(LIST_KEY) !== 'grid'; } catch (e) { return true; } })();
const dotDate = d => String(d || '').replace(/-/g, '.');
function rowHTML(m, opts = {}) {
    const wish = isWatchlist(m);
    const pred = wish ? predOf(m) : null;
    const times = viewingsOf(m).length;
    const last = lastWatched(m);
    const memo = cleanMemo(m.memo);
    const meta = [m.year, m.region, directorsOf(m)[0]].filter(Boolean).join(' · ');
    const rate = wish ? (pred ? `<span class="m-row-star predict">예상 ★ ${fmt(pred.rating)}</span>` : '') : `<span class="m-row-star">★ ${fmt(m.rating)}</span>`;
    const when = wish ? (m.addedDate ? `${dotDate(m.addedDate)} 담음` : '') : last ? `${dotDate(last)} 관람${times > 1 ? ` · ${times}회` : ''}` : '';
    const extra = opts.hint ? `<div class="m-row-hint">${esc(opts.hint)}</div>` : !wish && memo ? `<p class="m-row-memo">${esc(memo)}</p>` : '';
    return `<a class="m-row" href="#/film/${enc(m.id)}"><img class="m-row-poster" src="${esc(poster(m.poster_path, 'w185'))}" alt="" loading="lazy">
        <div class="m-row-body"><div class="m-row-title">${esc(m.title || '제목 없음')}</div>${meta ? `<div class="m-row-meta">${esc(meta)}</div>` : ''}
        ${rate || when ? `<div class="m-row-rate">${rate}${when ? `<span class="m-row-when">${esc(when)}</span>` : ''}</div>` : ''}${extra}
        ${wish && m.tmdb_id ? `<span class="m-row-ott" data-ott-card="${esc(m.id)}"></span>` : ''}</div></a>`;
}
const ICON_LIST = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4" width="5" height="7" rx="1"/><rect x="3.5" y="13" width="5" height="7" rx="1"/><path d="M11.5 6h9M11.5 9h6M11.5 15h9M11.5 18h6"/></svg>';
const ICON_GRID = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg>';
const listHead = (left = '') => isPhone()
    ? `<div class="list-head">${left}<div class="m-view-toggle" role="group" aria-label="보기 방식"><button type="button" data-list-mode="list" aria-pressed="${phoneList}" aria-label="목록으로 보기">${ICON_LIST}</button><button type="button" data-list-mode="grid" aria-pressed="${!phoneList}" aria-label="포스터로 보기">${ICON_GRID}</button></div></div>`
    : left;
function filmsBlock(items, hintOf) {
    const hint = m => (hintOf ? hintOf(m) : '');
    if (isPhone() && phoneList) return `<div class="m-list">${items.map(m => rowHTML(m, { hint: hint(m) })).join('')}</div>`;
    return `<div class="movie-grid-wrap">${items.map(m => cardHTML(m, { hint: hint(m) })).join('')}</div>`;
}
function pagedGrid(base, params, list, hintOf) {
    const totalPages = Math.max(1, Math.ceil(list.length / pageSize()));
    const page = Math.min(totalPages, Math.max(1, parseInt(params.p, 10) || 1));
    const items = list.slice((page - 1) * pageSize(), page * pageSize());
    return `${filmsBlock(items, hintOf)}${pagerHTML(base, params, page, totalPages)}`;
}
const pageHead = (title, desc) => `<h1 class="page-title">${title}</h1>${desc ? `<p class="page-desc">${esc(desc)}</p>` : ''}`;
const section = html => `<section class="section view-section">${html}</section>`;

/* ---------- 화면: 홈 ---------- */
function heroHTML(list) {
    heroTotal = list.length; heroIndex = 0;
    if (!list.length) return '';
    const slides = list.map(m => `<div class="hero-slide">
        <div class="hero-bg" style="background-image:url('${esc(poster(m.poster_path, TOUCH ? 'w185' : 'w500'))}')"></div>
        <div class="hero-overlay"></div>
        <a class="hero-content" href="#/film/${enc(m.id)}">
            <img src="${esc(poster(m.poster_path))}" class="hero-poster-img" alt="">
            <div class="hero-info">
                <h2 class="hero-title">${esc(m.title)}</h2>
                <div class="hero-meta"><span class="hero-rating">★ ${fmt(m.rating)}</span><span>${esc(m.year || '-')}</span><span>${esc(m.director || '-')} 감독</span><span>${esc(m.genre || '-')}</span></div>
                ${cleanMemo(m.memo) ? `<div class="hero-desc">"${esc(cleanMemo(m.memo))}"</div>` : ''}
            </div>
        </a>
    </div>`).join('');
    const controls = list.length > 1 ? `
        <button type="button" class="hero-nav left" data-hero="-1" aria-label="이전 영화">&#10094;</button>
        <button type="button" class="hero-nav right" data-hero="1" aria-label="다음 영화">&#10095;</button>
        <div class="hero-dots">${list.map((_, i) => `<button type="button" class="hero-dot ${i === 0 ? 'active' : ''}" data-hero-go="${i}"${i === 0 ? ' aria-current="true"' : ''} aria-label="${i + 1}번째 영화"></button>`).join('')}</div>` : '';
    return `<div class="hero-slider-wrapper view-section" id="hero"><div class="hero-slides-container" id="hero-slides-container">${slides}</div>${controls}</div>`;
}
function goHero(i) {
    if (!heroTotal) return;
    heroIndex = (i + heroTotal) % heroTotal;
    const box = $('hero-slides-container');
    if (box) box.style.transform = `translateX(-${heroIndex * 100}%)`;
    document.querySelectorAll('.hero-dot').forEach((d, n) => { d.classList.toggle('active', n === heroIndex); if (n === heroIndex) d.setAttribute('aria-current', 'true'); else d.removeAttribute('aria-current'); });
}
function initHeroSwipe() {
    const hero = $('hero');
    if (!hero) return;
    let sx = 0, sy = 0, swiped = false;
    hero.addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; swiped = false; }, { passive: true });
    hero.addEventListener('touchend', e => {
        const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
        if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4) { swiped = true; goHero(heroIndex + (dx < 0 ? 1 : -1)); }
    }, { passive: true });
    hero.addEventListener('click', e => { if (swiped) { e.preventDefault(); swiped = false; } }, true);
}
const filmStrip = list => list.map(m => `<a class="dir-film" href="#/film/${enc(m.id)}"><img src="${esc(poster(m.poster_path, 'w185'))}" alt="" loading="lazy"><span class="dir-film-title">${esc(m.title)}</span><div class="dir-film-rate">★ ${fmt(m.rating)}</div></a>`).join('');
const myDirectors = () => directorStats().filter(d => d.count >= 2).sort((a, b) => b.count - a.count || b.avg - a.avg);
let stackOpen = -1;
const dirMeta = d => `${d.count}편, 평균 <b>★ ${fmt(d.avg)}</b>`;
const stackColumns = () => (matchMedia('(max-width: 800px)').matches ? 2 : 4);
function dirsHTML() {
    const list = myDirectors();
    const cols = stackColumns();
    let html = '';
    list.forEach((d, i) => {
        html += `<button type="button" class="stack-item ${i === stackOpen ? 'open' : ''}" data-stack="${i}" aria-expanded="${i === stackOpen}"><div class="stack">${d.list.slice(0, 5).map(m => `<img src="${esc(poster(m.poster_path, 'w185'))}" alt="" loading="lazy">`).join('')}</div><div class="stack-name">${esc(d.name)}</div><div class="stack-meta">${dirMeta(d)}</div></button>`;
        const rowEnd = Math.min(list.length - 1, Math.floor(i / cols) * cols + cols - 1);
        if (i === rowEnd && stackOpen >= 0 && Math.floor(stackOpen / cols) === Math.floor(i / cols) && list[stackOpen]) {
            const o = list[stackOpen];
            html += `<div class="stack-panel"><div class="stack-panel-head"><span class="stack-panel-name">${esc(o.name)}</span><span class="stack-meta">${dirMeta(o)}</span><a class="dir-all" href="#/director/${enc(o.name)}">전체 보기</a></div><div class="dir-strip">${filmStrip(o.list)}</div></div>`;
        }
    });
    return `<div class="stack-grid">${html}</div>`;
}
const REPO_URL = 'https://github.com/cheezetomato/cheezetomato.github.io';
const starsHTML = v => { let s = ''; for (let i = 1; i <= 5; i++) s += `<span class="${v >= i ? 'st-full' : v >= i - 0.5 ? 'st-half' : 'st-empty'}">★</span>`; return `<span class="mini-stars" aria-label="${fmt(v)}점">${s}</span>`; };
const allViewings = () => films().flatMap(m => viewingsOf(m).filter(v => v.date).map(v => ({ m, v }))).sort((a, b) => String(b.v.date).localeCompare(String(a.v.date)));
function reviewsHTML() {
    const seen = new Set(), picks = [];
    for (const e of allViewings()) { if (e.v.memo && !seen.has(e.m.id)) { seen.add(e.m.id); picks.push(e); } if (picks.length === 3) break; }
    if (!picks.length) return '';
    return section(`<div class="section-header"><div><div class="section-title">최근 리뷰</div></div></div>
        <div class="review-list">${picks.map(({ m, v }) => `<a class="review-row" href="#/film/${enc(m.id)}"><img src="${esc(poster(m.poster_path, 'w154'))}" alt="" loading="lazy">
            <div class="review-body"><div class="review-head"><span class="review-title">${esc(m.title)}</span><span class="review-year">${esc(m.year || '')}</span></div>
            <div class="review-meta">${starsHTML(v.rating)}<span>${esc(v.date.replace(/-/g, '.'))}${v.first ? '' : ' 재관람'}</span></div>
            <p class="review-text">${esc(v.memo)}</p></div></a>`).join('')}</div>`);
}
function diaryHTML() {
    const views = allViewings();
    if (!views.length) return '';
    const ym = views[0].v.date.slice(0, 7), rows = views.filter(e => e.v.date.startsWith(ym));
    const [y, mo] = ym.split('-');
    return section(`<div class="section-header"><div><div class="section-title">관람 일기</div><p class="section-desc">${y}년 ${+mo}월에 본 영화 ${rows.length}편</p></div><a class="section-more" href="${esc(hashOf('stats', { y }))}">통계 보기</a></div>
        <ol class="diary">${rows.slice(0, 12).map(({ m, v }) => `<li><a class="diary-row" href="#/film/${enc(m.id)}"><span class="diary-day">${+v.date.slice(8)}</span><img src="${esc(poster(m.poster_path, 'w92'))}" alt="" loading="lazy">
            <span class="diary-title"><b>${esc(m.title)}</b><small>${esc([m.year, directorsOf(m)[0]].filter(Boolean).join(', '))}</small></span>
            ${v.first ? '' : '<span class="diary-tag">재관람</span>'}${starsHTML(v.rating)}</a></li>`).join('')}</ol>
        ${rows.length > 12 ? `<a class="diary-more" href="${esc(hashOf('stats', { y }))}">나머지 ${rows.length - 12}편 더 보기</a>` : ''}`);
}
const LANG = (window.I18N && window.I18N.lang) || 'ko';
const L = o => o[LANG] ?? o.ko;
const RATING_GUIDE = [
    [5, { ko: '인생 영화. 보고 나서도 장면 하나가 계속 떠오르는, 여운이 남는 작품', en: 'A favourite. One scene keeps replaying in my head long after.', ja: '人生の一本。観たあともある場面が頭の中で繰り返される、余韻の残る作品' }],
    [4.5, { ko: '흠잡을 데가 거의 없지만, 여운까지 남지는 않은 작품', en: 'Close to flawless, though it didn’t quite stay with me.', ja: 'ほぼ非の打ちどころがないが、余韻までは残らなかった作品' }],
    [4, { ko: '명작. 스토리와 연출 모두 만족했고, 누구에게나 추천할 수 있는 작품', en: 'A great film. Story and direction both landed; I’d recommend it to anyone.', ja: '名作。ストーリーも演出も満足で、誰にでも勧められる作品' }],
    [3.5, { ko: '괜찮았지만 한 부분이 모자라 명작은 아닌 작품. 취향이 맞는 사람에게만 추천', en: 'Good, but one part fell short. I’d only recommend it to the right person.', ja: '良かったが一部が物足りず、名作とは言えない作品。好みが合う人にだけ勧めたい' }],
    [3, { ko: '무난하게 볼 만했던 작품', en: 'Fine to watch.', ja: '無難に楽しめた作品' }],
    [2.5, { ko: '기대보다 아쉬웠던 작품', en: 'Below what I hoped for.', ja: '期待より物足りなかった作品' }],
    [2, { ko: '다시 보지는 않을 것 같은 작품', en: 'Probably not watching it again.', ja: 'もう観ないと思う作品' }]
];
function viewAbout() {
    const list = films(), views = allViewings();
    const first = views.length ? views[views.length - 1].v.date : '';
    const dirCount = new Set(list.flatMap(directorsOf)).size;
    const count = s => s === 2 ? list.filter(m => num(m.rating) <= 2).length : list.filter(m => num(m.rating) === s).length;
    const unit = n => L({ ko: `${n}편`, en: `${n}`, ja: `${n}本` });
    const ext = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
    const T = {
        lede: L({ ko: 'cheezetomato의 영화 기록장입니다. 극장이나 집에서 본 영화를 별점과 한줄평으로 남기고, 다시 본 영화는 볼 때마다 따로 기록합니다. Letterboxd처럼 내 기록을 한곳에 모아 보고 싶어서 직접 만들었습니다.',
                  en: 'This is cheezetomato’s film diary. Every film I watch, at the cinema or at home, gets a star rating and a short review, and rewatches are logged each time. I built it to keep my own record in one place, a bit like Letterboxd.',
                  ja: 'cheezetomatoの映画の記録です。映画館や家で観た映画に星評価と短いレビューを残し、観直した映画はその都度記録しています。Letterboxdのように自分の記録を一か所にまとめたくて作りました。' }),
        nums: [[L({ ko: '첫 기록', en: 'First entry', ja: '最初の記録' }), first ? esc(first.replace(/-/g, '.')) : '-'],
               [L({ ko: '기록한 영화', en: 'Films logged', ja: '記録した映画' }), L({ ko: `${list.length}편`, en: `${list.length}`, ja: `${list.length}本` })],
               [L({ ko: '관람 횟수', en: 'Viewings', ja: '鑑賞回数' }), L({ ko: `${views.length}번`, en: `${views.length}`, ja: `${views.length}回` })],
               [L({ ko: '감독', en: 'Directors', ja: '監督' }), L({ ko: `${dirCount}명`, en: `${dirCount}`, ja: `${dirCount}人` })]],
        guide: L({ ko: '별점 기준', en: 'How I rate', ja: '星の基準' }),
        guideNote: L({ ko: '2.0 칸에는 2.0 이하를 모두 셉니다.', en: 'The 2.0 row counts everything rated 2.0 or lower.', ja: '2.0の欄には2.0以下をすべて数えます。' }),
        why: L({ ko: '별점이 갈리는 지점', en: 'What decides a rating', ja: '星が分かれるところ' }),
        whyList: L({
            ko: ['4점이 명작의 기준선입니다. 스토리와 연출이 둘 다 일정 수준을 넘어야 하고, 하나라도 모자라면 3.5점입니다.',
                 '좋은 부분이 아무리 커도 가장 약한 부분이 점수를 정합니다. 급하게 마무리된 결말은 별 하나를 깎습니다.',
                 '4.5점까지는 얼마나 잘 만들었는지로, 5점은 보고 나서 무엇이 남았는지로 정합니다.',
                 '공식대로 흘러가는 뻔한 플롯에는 박하고, 자기만의 철학과 신념을 가진 인물에게는 후합니다.',
                 '별점은 보고 나서 바로 매깁니다. 시간이 지나 여운이 커진 영화는 다시 볼 때 별점에 반영합니다.'],
            en: ['4 stars is the line for a great film. Story and direction both have to clear the bar; if either falls short, it’s 3.5.',
                 'However strong the best parts are, the weakest part sets the score. A rushed ending costs a full star.',
                 'Up to 4.5 is about how well it’s made. 5 is about what stays with me afterwards.',
                 'I’m tough on formulaic plots and generous to characters with a philosophy or conviction of their own.',
                 'I rate right after watching. If a film grows on me over time, the rewatch rating catches it.'],
            ja: ['4点が名作の基準線です。ストーリーと演出の両方が一定の水準を超える必要があり、どちらかが足りなければ3.5点です。',
                 '良いところがどれだけ大きくても、いちばん弱いところが点数を決めます。急ぎ足で終わる結末は星ひとつ分下がります。',
                 '4.5点まではどれだけよく作られているかで、5点は観たあとに何が残ったかで決めます。',
                 'お決まりの筋書きには厳しく、自分なりの哲学や信念を持つ人物には甘めです。',
                 '星は観てすぐに付けます。時間が経って余韻が大きくなった映画は、観直したときの星に反映します。'] }),
        how: L({ ko: '기록하는 방법', en: 'How I log', ja: '記録のしかた' }),
        howList: L({
            ko: ['영화를 본 날짜를 기준으로 기록합니다.', '다시 본 영화는 회차마다 날짜, 별점, 한줄평을 따로 남깁니다. 대표 별점은 가장 최근 회차를 따릅니다.', '보고 싶은 영화는 <a href="#/watchlist">Watchlist</a>에 담아두고, 보고 나면 본 영화로 옮깁니다.', '한 해 기록은 <a href="#/stats">Stats</a>에서 월별, 평점별, 감독별로 볼 수 있습니다.'],
            en: ['Each entry is dated by the day I watched the film.', 'Rewatches get their own date, rating and review. The main rating follows the latest viewing.', 'Films I want to see go on the <a href="#/watchlist">Watchlist</a> and move over once I’ve watched them.', '<a href="#/stats">Stats</a> breaks each year down by month, rating and director.'],
            ja: ['観た日を基準に記録します。', '観直した映画は回ごとに日付・星・レビューを残します。代表の星は最新の回に合わせます。', '観たい映画は<a href="#/watchlist">Watchlist</a>に入れておき、観たら観た映画に移します。', '1年の記録は<a href="#/stats">Stats</a>で月別・評価別・監督別に見られます。'] }),
        built: L({ ko: '만든 방법', en: 'How it’s built', ja: '作り方' }),
        builtList: L({
            ko: [`GitHub Pages에 올린 HTML 파일 하나로 운영합니다. ${ext(REPO_URL, '소스 코드')}는 공개되어 있습니다.`, '기록은 Firebase에 저장하고, 매주 월요일 GitHub에 자동으로 백업합니다.', `영화 정보와 포스터는 ${ext('https://www.themoviedb.org/', 'TMDB')}, OTT 정보는 ${ext('https://www.justwatch.com/kr', 'JustWatch')}에서 가져옵니다.`],
            en: [`A single HTML file on GitHub Pages. The ${ext(REPO_URL, 'source code')} is public.`, 'Records live in Firebase and are backed up to GitHub every Monday.', `Film details and posters come from ${ext('https://www.themoviedb.org/', 'TMDB')}; streaming info comes from ${ext('https://www.justwatch.com/kr', 'JustWatch')}.`],
            ja: [`GitHub Pagesに置いたHTMLファイル1つで運営しています。${ext(REPO_URL, 'ソースコード')}は公開しています。`, '記録はFirebaseに保存し、毎週月曜日にGitHubへ自動でバックアップします。', `映画の情報とポスターは${ext('https://www.themoviedb.org/', 'TMDB')}、配信情報は${ext('https://www.justwatch.com/kr', 'JustWatch')}から取得しています。`] }),
        maker: L({ ko: '만든 사람', en: 'Made by', ja: '制作' })
    };
    return section(`<div class="about">
        ${pageHead('소개')}
        <p class="about-lede">${T.lede}</p>
        <dl class="about-nums">${T.nums.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
        <h2 class="about-h">${T.guide}</h2>
        <ul class="guide">${RATING_GUIDE.map(([s, t]) => `<li><a href="${esc(hashOf('rating', { r: s.toFixed(1) }))}">${starsHTML(s)}<span class="guide-text">${esc(L(t))}</span><span class="guide-count">${unit(count(s))}</span></a></li>`).join('')}</ul>
        <p class="about-note">${T.guideNote}</p>
        <h2 class="about-h">${T.why}</h2>
        <ul class="about-list">${T.whyList.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
        <h2 class="about-h">${T.how}</h2>
        <ul class="about-list">${T.howList.map(x => `<li>${x}</li>`).join('')}</ul>
        <h2 class="about-h">${T.built}</h2>
        <ul class="about-list">${T.builtList.map(x => `<li>${x}</li>`).join('')}</ul>
        <h2 class="about-h">${T.maker}</h2>
        <p class="about-text">${ext('https://github.com/cheezetomato', 'cheezetomato')} (GitHub)</p>
    </div>`);
}
function viewHome() {
    const recent = [...films()].sort(byRecent);
    const perfect = recent.filter(m => num(m.rating) === 5);
    const heroList = (perfect.length ? perfect : [...recent].sort(byRating)).slice(0, 5);
    const heroIds = new Set(heroList.map(m => m.id));
    const restPerfect = perfect.filter(m => !heroIds.has(m.id));
    const myDirs = myDirectors();
    return heroHTML(heroList)
        + carouselHTML('recent', '최근 본 영화', null, recent.slice(0, 24), '#/all')
        + reviewsHTML()
        + carouselHTML('perfect', '만점 5.0', null, restPerfect, '#/rating')
        + carouselHTML('wish', '보고싶어요', null, wishes().slice(0, 18), '#/watchlist')
        + diaryHTML()
        + (myDirs.length ? section(`<div class="section-header"><div><div class="section-title">자주 본 감독</div></div></div><div id="my-dirs">${dirsHTML()}</div>`) : '');
}

/* ---------- 화면: 전체 ---------- */
const SORTS = {
    recent: ['최근 본 순', byRecent],
    rating: ['평점 높은 순', byRating],
    rating_asc: ['평점 낮은 순', (a, b) => num(a.rating) - num(b.rating) || byRecent(a, b)],
    year: ['개봉 최신순', (a, b) => num(b.year) - num(a.year) || byRecent(a, b)],
    year_asc: ['개봉 오래된 순', (a, b) => num(a.year) - num(b.year) || byRecent(a, b)],
    title: ['제목순', (a, b) => String(a.title).localeCompare(String(b.title), 'ko')]
};
const selectHTML = (param, label, value, options) => `<label class="tool"><span>${label}</span><select data-param="${param}">${options.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
function viewAll(r) {
    const p = r.params;
    const all = films();
    const genres = [...groupBy(all, genresOf)].sort((a, b) => b[1].length - a[1].length).map(([g, l]) => [g, `${g} (${l.length})`]);
    const regions = [...groupBy(all, m => [m.region || '기타'])].sort((a, b) => b[1].length - a[1].length).map(([g, l]) => [g, `${g} (${l.length})`]);
    let list = all;
    if (p.genre) list = list.filter(m => genresOf(m).includes(p.genre));
    if (p.region) list = list.filter(m => (m.region || '기타') === p.region);
    list = [...list].sort((SORTS[p.sort] || SORTS.recent)[1]);
    const active = p.genre || p.region || (p.sort && p.sort !== 'recent');
    const toolbar = `<div class="toolbar">
        ${selectHTML('sort', '정렬', p.sort || 'recent', Object.entries(SORTS).map(([k, v]) => [k, v[0]]))}
        ${selectHTML('genre', '장르', p.genre, [['', '전체 장르'], ...genres])}
        ${selectHTML('region', '국가', p.region, [['', '전체 국가'], ...regions])}
        ${active ? '<a class="tool-reset" href="#/all">초기화</a>' : ''}
    </div>`;
    return section(`${pageHead('전체 영화')}${toolbar}${listHead(`<p class="result-count">총 ${list.length}편</p>`)}${list.length ? pagedGrid('all', p, list) : '<div class="empty-state">조건에 맞는 영화가 없습니다.</div>'}`);
}
/* ---------- 화면: 평점 ---------- */
function viewRating(r) {
    const recent = [...films()].sort(byRecent);
    const groups = [...groupBy(recent, m => [fmt(m.rating)])].sort((a, b) => num(b[0]) - num(a[0]));
    const selected = groups.find(([k]) => k === r.params.r);
    const chips = `<a class="chip ${selected ? '' : 'active'}" href="#/rating"${selected ? '' : ' aria-current="true"'}>전체 <span class="chip-n">${recent.length}편</span></a>` + groups.map(([k, l]) => {
        const on = selected && selected[0] === k;
        return `<a class="chip ${on ? 'active' : ''}" href="${esc(hashOf('rating', on ? {} : { r: k }))}"${on ? ' aria-current="true"' : ''}>★ ${k} <span class="chip-n">${l.length}편</span></a>`;
    }).join('');
    const head = pageHead('평점별');
    if (selected) return section(`${head}<div class="rating-filter">${chips}</div>${listHead()}${pagedGrid('rating', { r: selected[0], p: r.params.p }, selected[1])}`);
    return section(`${head}<div class="rating-filter">${chips}</div>`)
        + groups.map(([k, l], i) => carouselHTML(`rating-${i}`, `★ ${k} <span style="font-size:0.85rem;color:var(--text-dim);font-weight:normal;margin-left:4px;">${l.length}편</span>`, null, l, hashOf('rating', { r: k }))).join('');
}

/* ---------- 화면: 검색 ---------- */
function matchField(m, q) {
    if (norm(m.title).includes(q) || (LANG !== 'ko' && norm(window.I18N.t(m.title || '')).includes(q))) return { score: 4, hint: '' };
    if (LANG !== 'ko') { const ld = directorsOf(m).find(d => norm(window.I18N.t(d)).includes(q)); if (ld) return { score: 3, hint: `감독 ${ld}` }; }
    const dir = directorsOf(m).find(d => norm(d).includes(q));
    if (dir) return { score: 3, hint: `감독 ${dir}` };
    const cast = (Array.isArray(m.cast) ? m.cast : []).find(c => norm(c).includes(q));
    if (cast) return { score: 3, hint: `출연 ${cast}` };
    const g = genresOf(m).find(x => norm(x).includes(q));
    if (g) return { score: 2, hint: `장르 ${g}` };
    if (norm(m.region).includes(q)) return { score: 2, hint: `국가 ${m.region}` };
    if (String(m.year || '') === q) return { score: 2, hint: `${m.year}년 개봉` };
    const memo = viewingsOf(m).find(v => norm(v.memo).includes(q));
    if (memo) return { score: 1, hint: `"${memo.memo}"` };
    return null;
}
function viewSearch(r) {
    const raw = r.seg.slice(1).join('/');
    const q = norm(raw);
    const hints = new Map();
    const run = list => list.map(m => ({ m, f: matchField(m, q) })).filter(x => x.f).sort((a, b) => b.f.score - a.f.score || byRecent(a.m, b.m)).map(x => { hints.set(x.m.id, x.f.hint); return x.m; });
    const list = q ? run(films()) : [];
    const wish = q ? run(wishes()) : [];
    const head = pageHead(`'${raw}' 검색 결과`, `${list.length + wish.length}편`);
    if (!list.length && !wish.length) return section(`${head}<div class="empty-state">찾는 영화가 없습니다.<br>제목, 감독, 배우, 장르로 검색해 보세요.</div>`);
    return section(`${head}${listHead()}${list.length ? pagedGrid(`search/${enc(raw)}`, r.params, list, m => hints.get(m.id)) : ''}${wish.length ? `<h2 class="sub-title">보고 싶은 영화</h2>${filmsBlock(wish, m => hints.get(m.id))}` : ''}`);
}

/* ---------- 화면: 감독 ---------- */
function viewDirector(r) {
    const name = r.seg.slice(1).join('/');
    const d = directorStats().find(x => x.name === name);
    if (!d) return section('<a class="back-link" href="#/">첫 화면으로</a><div class="empty-state">이 감독의 기록을 찾지 못했습니다.</div>');
    const years = d.list.map(m => num(m.year)).filter(Boolean);
    const fives = d.list.filter(m => num(m.rating) === 5).length;
    return section(`<a class="back-link" href="#/">첫 화면으로</a>${pageHead(esc(d.name))}
        <div class="kpi-row">
            <div class="kpi"><div class="kpi-label">본 작품</div><div class="kpi-value">${d.count}<small>편</small></div></div>
            <div class="kpi"><div class="kpi-label">평균 평점</div><div class="kpi-value">${fmt(d.avg)}</div></div>
            <div class="kpi"><div class="kpi-label">5.0 작품</div><div class="kpi-value">${fives}<small>편</small></div></div>
            <div class="kpi"><div class="kpi-label">작품 연도</div><div class="kpi-value" style="font-size:1.15rem;padding-top:7px;">${years.length ? `${Math.min(...years)}–${Math.max(...years)}` : '-'}</div></div>
        </div>
        <h2 class="sub-title">평점순 작품</h2>${listHead()}${filmsBlock(d.list)}`);
}

/* ---------- 화면: 통계 ---------- */
const tableOf = (title, head, rows) => `<details class="chart-table"><summary>표로 보기</summary><table><caption hidden>${esc(title)}</caption><thead><tr><th>${esc(head)}</th><th>편수</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.label)}</td><td>${r.value}</td></tr>`).join('')}</tbody></table></details>`;
function vBars(title, sub, head, rows, opts = {}) {
    const max = Math.max(1, ...rows.map(r => r.value));
    const peak = rows.reduce((b, r, i) => (r.value > (rows[b]?.value ?? -1) ? i : b), 0);
    return `<div class="chart-card ${opts.wide ? 'wide' : ''}"><h3 class="chart-title">${esc(title)}</h3>${sub ? `<p class="chart-sub">${esc(sub)}</p>` : ''}
        <div class="bars-v" role="img" aria-label="${esc(`${title}. ${rows.map(r => `${r.label} ${r.value}편`).join(', ')}`)}">${rows.map((r, i) => `<div class="bar-col" data-tip="${esc(`${r.tip || r.label} ${r.value}편`)}">${r.value > 0 && (opts.allLabels || i === peak) ? `<span class="bar-peak">${r.value}</span>` : ''}<div class="bar-fill" style="height:${(r.value / max) * 82}%;${r.shade !== undefined ? `--shade:${r.shade}%` : ''}"></div></div>`).join('')}</div>
        <div class="bar-axis"></div><div class="bars-x">${rows.map(r => `<span>${esc(r.label)}</span>`).join('')}</div>${tableOf(title, head, rows)}</div>`;
}
function hBars(title, sub, head, rows) {
    const max = Math.max(1, ...rows.map(r => r.value));
    return `<div class="chart-card"><h3 class="chart-title">${esc(title)}</h3>${sub ? `<p class="chart-sub">${esc(sub)}</p>` : ''}${rows.length ? rows.map(r => {
        const inner = `<span class="hbar-label">${r.img ? `<img src="${esc(r.img)}" alt="" loading="lazy">` : ''}<span>${esc(r.label)}</span></span><div class="hbar-track"><div class="hbar-fill" style="width:${(r.value / max) * 100}%"></div></div><span class="hbar-val">${r.value}</span>`;
        return r.href ? `<a class="hbar" href="${esc(r.href)}" data-tip="${esc(`${r.label} ${r.value}편`)}">${inner}</a>` : `<div class="hbar" data-tip="${esc(`${r.label} ${r.value}편`)}">${inner}</div>`;
    }).join('') : '<p class="chart-sub">기록이 없습니다.</p>'}${rows.length ? tableOf(title, head, rows) : ''}</div>`;
}
/* 포스터를 쌓아 만든 막대: 한 칸이 영화 한 번 */
function posterBars(title, cols) {
    const max = Math.max(1, ...cols.map(c => c.items.length));
    const slice = Math.max(5, Math.min(20, Math.floor((210 - 2 * max) / max)));
    const peak = cols.reduce((b, c, i) => (c.items.length > cols[b].items.length ? i : b), 0);
    const rows = cols.map(c => ({ label: c.tip, value: c.items.length }));
    return `<div class="chart-card wide"><h3 class="chart-title">${esc(title)}</h3>
        <div class="pbars" style="--slice:${slice}px;grid-template-columns:repeat(${cols.length},minmax(0,1fr));">${cols.map((c, i) => `<div class="pbar${i === peak && c.items.length ? ' peak' : ''}" aria-label="${esc(`${c.tip} ${c.items.length}편`)}">
            ${c.items.length ? `<span class="pbar-n">${c.items.length}</span>` : ''}
            ${c.items.map(e => `<a class="pslice" href="#/film/${enc(e.m.id)}" style="background-image:url('${esc(poster(e.m.poster_path, 'w154'))}')" data-tip="${esc(`${e.m.title}  ★ ${fmt(e.v.rating)}  ${e.v.date}`)}" aria-label="${esc(e.m.title)}"></a>`).join('')}
        </div>`).join('')}</div>
        <div class="bar-axis"></div><div class="bars-x">${cols.map(c => `<span>${esc(c.label)}</span>`).join('')}</div>${tableOf(title, '기간', rows)}</div>`;
}
/* 폰용 월별 관람: 12개 막대 중 하나를 누르면 아래에 그 달 영화가 나온다 */
let statMonths = [];
const monthFilmsHTML = c => `<div class="m-month-head"><b>${esc(c.tip)}</b><span>${c.items.length}편</span></div>${c.items.length
    ? `<div class="dir-strip m-month-strip">${[...c.items].reverse().map(e => `<a class="dir-film" href="#/film/${enc(e.m.id)}"><img src="${esc(poster(e.m.poster_path, 'w185'))}" alt="" loading="lazy"><span class="dir-film-title">${esc(e.m.title)}</span><div class="dir-film-rate">★ ${fmt(e.v.rating)} · ${+e.v.date.slice(8)}일</div></a>`).join('')}</div>`
    : '<p class="chart-sub">이 달에 본 영화가 없습니다.</p>'}`;
function monthPickerHTML(title, cols) {
    statMonths = cols;
    const max = Math.max(1, ...cols.map(c => c.items.length));
    let pick = -1;
    cols.forEach((c, i) => { if (c.items.length) pick = i; });
    if (pick < 0) pick = 0;
    return `<div class="chart-card wide m-months"><h3 class="chart-title">${esc(title)}</h3><p class="chart-sub">막대를 누르면 그 달에 본 영화가 나와요</p>
        <div class="m-mbars">${cols.map((c, i) => `<button type="button" class="m-mbar${i === pick ? ' on' : ''}" data-month="${i}" aria-pressed="${i === pick}" aria-label="${esc(`${c.tip} ${c.items.length}편`)}"><span class="m-mbar-n">${c.items.length || ''}</span><span class="m-mbar-track"><span class="m-mbar-fill" style="height:${(c.items.length / max) * 100}%"></span></span><span class="m-mbar-x">${i + 1}월</span></button>`).join('')}</div>
        <div class="m-month-films" id="m-month-films">${monthFilmsHTML(cols[pick])}</div></div>`;
}
const stackImgs = list => `<div class="stack">${list.slice(0, 5).map(m => `<img src="${esc(poster(m.poster_path, 'w185'))}" alt="" loading="lazy">`).join('')}</div>`;
function viewStats(r) {
    const entries = films().flatMap(m => viewingsOf(m).filter(v => v.date).map(v => ({ m, v })));
    // 연도별로만 본다. 올해 탭은 기록이 없어도 늘 보이므로 새해가 되면 그 해 탭이 저절로 생긴다.
    const thisYear = today().slice(0, 4);
    const years = [...new Set([thisYear, ...entries.map(e => e.v.date.slice(0, 4))])].sort().reverse();
    const year = years.includes(r.params.y) ? r.params.y : thisYear;
    const scoped = entries.filter(e => e.v.date.startsWith(year)).sort((a, b) => String(b.v.date).localeCompare(String(a.v.date)));
    const unique = [...new Map(scoped.map(e => [e.m.id, e.m])).values()];
    const chips = years.map(y => `<a class="chip ${y === year ? 'active' : ''}" href="${hashOf('stats', { y })}">${y}년</a>`).join('');
    const title = `${year}년`;
    if (!scoped.length) return section(`${pageHead(title)}<div class="chip-list">${chips}</div><div class="empty-state">${year}년에 본 영화가 아직 없습니다.</div>`);

    const rewatchCount = scoped.filter(e => !e.v.first).length;
    const fives = scoped.filter(e => e.v.rating === 5).length;
    const mean = avg(scoped.map(e => e.v.rating));
    const top = (map, n) => [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'ko')).slice(0, n);
    const tally = keys => { const c = new Map(); scoped.forEach(e => keys(e).forEach(k => c.set(k, (c.get(k) || 0) + 1))); return c; };
    const dirMap = tally(e => directorsOf(e.m)), genreMap = tally(e => genresOf(e.m)), regionMap = tally(e => [e.m.region || '기타']);
    const decadeMap = tally(e => (num(e.m.year) ? [`${Math.floor(num(e.m.year) / 10) * 10}년대`] : []));
    const filmsOf = pred => [...new Map(scoped.filter(pred).map(e => [e.m.id, e.m])).values()];

    const periods = Array.from({ length: 12 }, (_, i) => { const k = `${year}-${String(i + 1).padStart(2, '0')}`; return { key: k, label: `${i + 1}월`, tip: `${year}년 ${i + 1}월` }; });
    periods.forEach(c => { c.items = scoped.filter(e => e.v.date.startsWith(c.key)).reverse(); });

    const ratingRows = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5].map(s => ({ label: s.toFixed(1), tip: `★ ${s.toFixed(1)}`, value: scoped.filter(e => e.v.rating === s).length, shade: Math.round(30 + s * 14) }));
    const decadeRows = [...decadeMap].sort((a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)).map(([label, value]) => ({ label: label.replace('년대', 's'), tip: label, value }));

    const bestScore = Math.max(...scoped.map(e => e.v.rating));
    const bestFilms = [...new Map(scoped.filter(e => e.v.rating === bestScore).map(e => [e.m.id, e])).values()];
    const [bestDir] = top(dirMap, 1), [bestGenre] = top(genreMap, 1);
    const busiest = [...periods].sort((a, b) => b.items.length - a.items.length)[0];
    const hlCard = (href, imgs, label, value, note) => `<${href ? `a href="${esc(href)}"` : 'div'} class="hl-card">${stackImgs(imgs)}<div class="hl-label">${label}</div><div class="hl-value">${esc(value)}</div><div class="hl-note">${note}</div></${href ? 'a' : 'div'}>`;
    const wall = unique.slice(0, 40).map(m => `<img src="${esc(poster(m.poster_path, 'w154'))}" alt="" loading="lazy">`).join('');

    return section(`<div class="stats-hero"><div class="stats-wall" aria-hidden="true">${wall}</div>
            <div class="stats-hero-inner">${pageHead(title)}<div class="chip-list" style="margin:0;">${chips}</div>
            <div class="kpi-row stats-kpis">
                <div class="kpi lead"><div class="kpi-value">${scoped.length}<small>번 관람</small></div></div>
                <div class="kpi"><div class="kpi-label">본 영화</div><div class="kpi-value">${unique.length}<small>편</small></div></div>
                <div class="kpi"><div class="kpi-label">평균 평점</div><div class="kpi-value">★ ${fmt(mean)}</div></div>
                <div class="kpi"><div class="kpi-label">5.0</div><div class="kpi-value">${fives}<small>번</small></div></div>
                <div class="kpi"><div class="kpi-label">재관람</div><div class="kpi-value">${rewatchCount}<small>번</small></div></div>
            </div></div></div>
        <div class="chart-grid">${isPhone() ? monthPickerHTML('월별 관람', periods) : posterBars('월별 관람', periods)}</div>
        <div class="hl-best"><h3 class="chart-title">${bestScore === 5 ? '★ 5.0을 준 영화' : `가장 높게 준 평점 ★ ${fmt(bestScore)}`} <span>${bestFilms.length}편</span></h3>
            <div class="dir-strip">${bestFilms.map(e => `<a class="dir-film" href="#/film/${enc(e.m.id)}"><img src="${esc(poster(e.m.poster_path, 'w185'))}" alt="" loading="lazy"><span class="dir-film-title">${esc(e.m.title)}</span><div class="dir-film-rate">${esc(e.v.date)}</div></a>`).join('')}</div></div>
        <div class="hl-grid">
            ${bestDir ? hlCard(`#/director/${enc(bestDir[0])}`, filmsOf(e => directorsOf(e.m).includes(bestDir[0])), '가장 많이 본 감독', bestDir[0], `${bestDir[1]}번`) : ''}
            ${hlCard(hashOf('all', { genre: bestGenre[0] }), filmsOf(e => genresOf(e.m).includes(bestGenre[0])), '가장 많이 본 장르', bestGenre[0], `${bestGenre[1]}번`)}
            ${hlCard('', busiest.items.map(e => e.m), '가장 많이 본 달', busiest.tip, `${busiest.items.length}번`)}
        </div>
        <div class="chart-grid">
            ${vBars('평점 분포', '', '평점', ratingRows, { allLabels: true })}
            ${vBars('개봉 시대', '', '시대', decadeRows, { allLabels: true })}
            ${hBars('많이 본 감독', '', '감독', top(dirMap, 8).map(([label, value]) => ({ label, value, href: `#/director/${enc(label)}`, img: poster(filmsOf(e => directorsOf(e.m).includes(label))[0]?.poster_path, 'w92') })))}
            ${hBars('많이 본 장르', '여러 장르인 영화는 각각 셉니다', '장르', top(genreMap, 8).map(([label, value]) => ({ label, value, href: hashOf('all', { genre: label }) })))}
            ${hBars('국가', '', '국가', top(regionMap, 8).map(([label, value]) => ({ label, value, href: hashOf('all', { region: label }) })))}
        </div>`);
}

/* ---------- AI 취향 분석 ---------- */
function aiRecHTML(r) {
    const kind = r.media_type === 'tv' ? 'tv' : 'movie';
    return `<div class="ai-rec">
        <a class="ai-rec-poster" href="https://www.themoviedb.org/${kind}/${enc(String(r.tmdb_id))}" target="_blank" rel="noopener" title="TMDB에서 보기"><img src="${esc(poster(r.poster_path, 'w342'))}" alt="" loading="lazy"></a>
        <div class="ai-rec-title">${esc(r.title)}</div>
        <div class="ai-rec-meta">${esc(r.year || '')}${num(r.rating) ? ` · 예상 ★ ${fmt(r.rating)}` : ''}</div>
        <div class="ai-rec-why" data-i18n-skip>${esc(r.reason)}</div>
        ${isAdmin ? `<button type="button" class="ai-rec-add" data-ai-add="${esc(r.title)}">담기</button>` : ''}
    </div>`;
}
const AI_SHOW = 12;
// 날마다 다른 순서 (같은 날엔 그대로라 새로고침해도 줄이 흔들리지 않음)
function dailyOrder(list) {
    let seed = [...today()].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;
    const rand = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
}
function aiRecsHTML() {
    // 모아 둔 추천(최대 30편)을 그날 순서로 섞고, 이미 담은 작품은 빼서 12편을 채운다 → 하나 담으면 다음 작품이 들어옴
    const known = new Set(docs.filter(m => m.tmdb_id).map(recKey));
    const pool = (Array.isArray(ai?.recommendations) ? ai.recommendations : []).filter(r => r && r.tmdb_id);
    const recs = dailyOrder(pool).filter(r => !known.has(recKey(r))).slice(0, AI_SHOW);
    return carouselHTML('ai-recs', '취향 저격 추천 <span class="ai-badge">AI</span>', '아직 기록하지 않은 작품 중 AI가 고른 영화', recs, null, aiRecHTML);
}
function addFromAi(title) {
    openForm('watchlist');
    $('input-title').value = title;
    searchTMDB();
}
async function loadAi() {
    try {
        const res = await fetch(AI_URL, { cache: 'no-store' });
        if (!res.ok) return;
        const j = await res.json();
        if (!j || typeof j !== 'object') return;
        if (stableJSON(j) === stableJSON(ai)) return;
        ai = j;
        try { localStorage.setItem(AI_CACHE_KEY, JSON.stringify(j)); } catch (e) { /* 저장 공간 없음 */ }
        if (dataReady) quietRefresh();
    } catch (e) { /* 아직 결과가 없거나 못 받으면 AI 칸만 안 보인다 */ }
}

/* ---------- 화면: 보고 싶은 영화 ---------- */
function viewWatchlist() {
    const list = wishes();
    const add = isAdmin ? '<button type="button" class="btn-save" data-action="add-watchlist" style="margin-bottom:8px;">+ 보고 싶은 영화 추가</button>' : '';
    return section(`${pageHead('보고싶어요', `${list.length}편`)}${add}${list.length ? `${listHead()}${filmsBlock(list)}` : '<div class="empty-state">아직 담아둔 영화가 없습니다.</div>'}`) + aiRecsHTML();
}

/* ---------- 라우팅 ---------- */
const VIEWS = { home: viewHome, about: viewAbout, all: viewAll, rating: viewRating, director: viewDirector, stats: viewStats, watchlist: viewWatchlist, search: viewSearch };
const TITLES = { about: '소개', all: '전체 영화', rating: '평점별', stats: '통계', watchlist: '보고싶어요', search: '검색' };
function parseRoute() {
    const raw = location.hash.replace(/^#\/?/, '');
    const i = raw.indexOf('?');
    const path = i >= 0 ? raw.slice(0, i) : raw;
    const qs = i >= 0 ? raw.slice(i + 1) : '';
    const seg = path.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch { return s; } });
    return { seg, params: Object.fromEntries(new URLSearchParams(qs)) };
}
function renderView(r) {
    const name = r.seg[0] || 'home';
    const view = VIEWS[name] || viewHome;
    const main = $('main-content');
    main.classList.toggle('is-home', view === viewHome);
    main.classList.toggle('no-anim', quietRender);
    main.innerHTML = view(r);
    main.dataset.view = VIEWS[name] ? name : 'home';
    const active = name;
    document.querySelectorAll('[data-nav]').forEach(a => {
        const on = a.dataset.nav === active;
        a.classList.toggle('active', on);
        if (on) { a.setAttribute('aria-current', 'page'); a.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } else a.removeAttribute('aria-current');
    });
    $('footer-year').textContent = new Date().getFullYear();
    document.title = name === 'director' ? `${r.seg[1]} | Films.` : TITLES[name] ? `${TITLES[name]} | Films.` : 'Films. | 나의 영화 기록';
    initCarousels(); initHeroSwipe(); fillOttCards();
}
function onRoute() {
    if (!dataReady) return;
    const r = parseRoute();
    if (r.seg[0] === 'film') {
        detailFromApp = renderedKey !== null;
        if (renderedKey === null) { renderView({ seg: [], params: {} }); renderedKey = '#/'; lastViewHash = '#/'; }
        showDetail(r.seg[1]);
        return;
    }
    hideDetail();
    const key = location.hash || '#/';
    lastViewHash = key;
    if (key !== renderedKey) {
        const sameView = renderedKey !== null && renderedKey.split('?')[0] === key.split('?')[0];
        renderView(r);
        renderedKey = key;
        viewEntry = entryKey();
        // 뒤에서 조용히 다시 그릴 때는 화면 스크롤을 건드리지 않는다 (휴대폰에서 관성 스크롤이 뚝 멈추는 원인)
        if (quietRender) return;
        const saved = scrollMemory[viewEntry];
        if (saved) restoreScroll(saved);
        else if (!(r.seg[0] === 'search' && sameView)) window.scrollTo(0, 0);
    } else viewEntry = entryKey();
    const box = $('local-search-input');
    if (r.seg[0] !== 'search') box.value = '';
    else if (document.activeElement !== box) box.value = r.seg.slice(1).join('/');
}
/* 뒤로 가기 하면 보던 위치로: 기록마다 세로 위치와 가로 줄 위치를 기억 */
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
let scrollMemory = {};
try { scrollMemory = JSON.parse(sessionStorage.getItem('films-scroll') || '{}'); } catch { scrollMemory = {}; }
let viewEntry = null, restoring = false, saveTimer = 0;
function entryKey() {
    const st = history.state;
    if (st && st.k) return st.k;
    const k = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    history.replaceState({ ...(st || {}), k }, '', location.href);
    return k;
}
function rememberScroll() {
    if (!viewEntry || restoring || currentDetailId) return;
    const rows = {};
    document.querySelectorAll('#main-content [data-view]').forEach(v => { if (v.scrollLeft > 0) rows[v.dataset.view] = Math.round(v.scrollLeft); });
    scrollMemory[viewEntry] = { y: Math.round(scrollY), rows };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        const keys = Object.keys(scrollMemory);
        if (keys.length > 80) keys.slice(0, keys.length - 80).forEach(k => delete scrollMemory[k]);
        try { sessionStorage.setItem('films-scroll', JSON.stringify(scrollMemory)); } catch { /* 저장 공간 없음 */ }
    }, 250);
}
function restoreScroll(saved) {
    restoring = true;
    const apply = () => {
        Object.entries(saved.rows || {}).forEach(([id, left]) => { const v = document.querySelector(`#main-content [data-view="${id}"]`); if (v) v.scrollLeft = left; });
        window.scrollTo(0, saved.y || 0);
    };
    apply();
    requestAnimationFrame(apply);
    setTimeout(() => { apply(); restoring = false; }, 160);
}
document.addEventListener('scroll', rememberScroll, { capture: true, passive: true });

// 뒤에서 받은 데이터로 다시 그릴 때:
// - 사용자가 스크롤·터치 중이면 손을 뗀 뒤 잠깐 기다렸다가 바꾼다
// - 애니메이션 없이, 세로 스크롤은 건드리지 않고, 가로 줄 위치와 메인 슬라이드 위치는 그대로 둔다
let lastUserMove = 0, touching = false, quietTimer = 0;
['wheel', 'scroll', 'keydown'].forEach(t => addEventListener(t, () => { lastUserMove = performance.now(); }, { passive: true, capture: true }));
addEventListener('touchstart', () => { touching = true; lastUserMove = performance.now(); }, { passive: true, capture: true });
addEventListener('touchend', () => { touching = false; lastUserMove = performance.now(); }, { passive: true, capture: true });
addEventListener('touchcancel', () => { touching = false; }, { passive: true, capture: true });
function quietRefresh() {
    if (!dataReady) return;
    clearTimeout(quietTimer);
    const idle = performance.now() - lastUserMove;
    if (touching || idle < 1200 || [...document.querySelectorAll('.modal-overlay')].some(m => m.style.display === 'flex')) {
        quietTimer = setTimeout(quietRefresh, touching ? 600 : 1250 - idle);
        return;
    }
    const y = window.scrollY;
    const rows = {};
    document.querySelectorAll('#main-content [data-view]').forEach(v => { rows[v.dataset.view] = v.scrollLeft; });
    const hero = heroIndex;
    quietRender = true;
    try { refresh(); } finally { quietRender = false; }
    Object.entries(rows).forEach(([id, left]) => { const v = document.querySelector(`#main-content [data-view="${id}"]`); if (v && left) v.scrollLeft = left; });
    if (hero) {
        const box = $('hero-slides-container');
        if (box) { box.style.transition = 'none'; goHero(hero); box.offsetWidth; box.style.transition = ''; }
    }
    // 내용 높이가 줄어 위치가 밀렸을 때만 되돌린다
    if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y);
}
function refresh() {
    if (dataReady) writeCache();
    renderedKey = null;
    const r = parseRoute();
    if (r.seg[0] === 'film') { renderView(parseViewHash(lastViewHash)); renderedKey = lastViewHash; if (findDoc(r.seg[1])) showDetail(r.seg[1]); else closeDetail(); }
    else onRoute();
}
function parseViewHash(hash) {
    const saved = location.hash, state = history.state;
    history.replaceState(state, '', hash);
    const r = parseRoute();
    history.replaceState(state, '', saved || '#/');
    return r;
}

/* ---------- 상세 ---------- */
function showDetail(id) {
    const m = findDoc(id);
    if (!m) { toast('기록을 찾을 수 없습니다.'); history.replaceState(null, '', lastViewHash); hideDetail(); return; }
    currentDetailId = id;
    const wish = isWatchlist(m);
    const views = viewingsOf(m);
    $('detail-img').src = poster(m.poster_path);
    $('detail-img').alt = `${m.title} 포스터`;
    $('detail-banner').style.backgroundImage = m.poster_path ? `url('${poster(m.poster_path, TOUCH ? 'w500' : 'w780')}')` : 'none';
    $('detail-title').textContent = m.title || '제목 없음';
    $('detail-year').textContent = m.year || '-';
    const dirs = directorsOf(m);
    $('detail-director').textContent = dirs.length ? `${dirs.join(', ')} 감독` : '감독 미상';
    $('detail-director').href = dirs.length && !wish ? `#/director/${enc(dirs[0])}` : `#/search/${enc(dirs[0] || '')}`;
    const ratingBox = $('detail-rating');
    ratingBox.hidden = wish;
    if (!wish) {
        const val = num(m.rating); let stars = '';
        for (let i = 1; i <= 5; i++) stars += `<span class="${val >= i ? 'st-full' : val >= i - 0.5 ? 'st-half' : 'st-empty'}">★</span>`;
        ratingBox.innerHTML = `${stars}<span class="st-num">${val.toFixed(1)}</span>`;
    }
    const facts = [['국가', m.region || '기타']];
    if (genresOf(m).length) facts.push(['장르', genresOf(m).join(', ')]);
    if (m.media_type === 'tv') facts.push(['형식', m.season ? `시리즈 · 시즌 ${m.season}` : '시리즈']);
    const pred = wish ? predOf(m) : null;
    if (wish) facts.push(['상태', '보고 싶은 영화']);
    if (pred) facts.push(['AI 예상 별점', `★ ${fmt(pred.rating)}`]);
    else {
        facts.push([views.length > 1 ? '최근 관람' : '관람일', lastWatched(m) || '날짜 미상']);
        if (views.length > 1) facts.push(['관람 횟수', `${views.length}회`]);
    }
    $('detail-tags').innerHTML = facts.map(([k, v]) => `<div class="detail-fact"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')
        + (wish && m.tmdb_id ? `<div class="detail-fact detail-ott"><dt>볼 수 있는 곳</dt><dd data-ott-detail="${esc(m.id)}"><span class="ott-wait">확인 중</span></dd></div>` : '');
    if (wish && m.tmdb_id) fillOttDetail(m);

    const actions = isAdmin ? [`<button type="button" class="btn-ghost" data-action="copy-link">링크 복사</button>`] : [];
    if (isAdmin && wish) actions.unshift(`<button type="button" class="btn-ghost" data-action="convert">본 영화로 기록</button>`, `<button type="button" class="btn-ghost" data-edit="${esc(id)}">수정</button>`);
    if (isAdmin && !wish) actions.unshift(`<button type="button" class="btn-ghost" data-action="open-rewatch">다시 봤어요</button>`, `<button type="button" class="btn-ghost" data-edit="${esc(id)}">수정</button>`);
    $('detail-actions').innerHTML = actions.join('');

    const memo = cleanMemo(m.memo);
    const hist = views.length > 1 && !wish;
    $('detail-memo-box').hidden = wish ? !pred : hist;
    $('detail-memo-label').textContent = wish ? 'AI가 본 이유' : '내 리뷰';
    $('detail-memo').textContent = wish ? (pred?.reason || '') : memo || '기록된 한줄평이 없습니다.';
    $('detail-history-sec').hidden = !hist;
    $('detail-history').innerHTML = hist ? views.map(v => `<li><div class="tl-head"><span>${esc(v.date || '날짜 미상')}</span><span class="tl-rate">★ ${fmt(v.rating)}</span><span style="color:var(--text-dim);font-weight:500;">${v.first ? '첫 관람' : '재관람'}</span>${isAdmin ? `<span class="tl-tools"><button type="button" class="tl-btn" data-edit-rewatch="${v.first ? 'first' : v.idx}">수정</button>${v.first ? '' : `<button type="button" class="tl-btn del" data-del-rewatch="${v.idx}">삭제</button>`}</span>` : ''}</div>${v.memo ? `<div class="tl-memo">${esc(v.memo)}</div>` : ''}</li>`).join('') : '';

    const others = dirs.length ? films().filter(x => x.id !== id && directorsOf(x).some(d => dirs.includes(d))).sort(byRating) : [];
    $('detail-more-sec').hidden = !others.length;
    $('detail-more').innerHTML = filmStrip(others);
    $('detail-overview-sec').hidden = true;
    $('detail-cast-sec').hidden = true;
    showModal('detail-modal', true);
    document.querySelector('#detail-modal .modal-content').scrollTop = 0;
    document.title = `${m.title} | Films.`;
    loadTmdbDetail(m, id);
}
async function loadTmdbDetail(m, id) {
    if (!m.tmdb_id) return;
    const type = m.media_type === 'tv' ? 'tv' : 'movie';
    const key = `${type}/${m.tmdb_id}`;
    try {
        const lang = (window.I18N && window.I18N.tmdbLang) || 'ko-KR';
        const load = k => tmdbCache.has(k) ? tmdbCache.get(k) : fetch(`https://api.themoviedb.org/3/${k}?api_key=${TMDB_API_KEY}&language=${lang}&append_to_response=credits`).then(res => res.json()).then(j => { tmdbCache.set(k, j); return j; });
        const sKey = type === 'tv' && m.season ? `${key}/season/${m.season}` : null;
        const [data, sData] = await Promise.all([load(key), sKey ? load(sKey).catch(() => ({})) : {}]);
        if (currentDetailId !== id) return;
        if (data.backdrop_path) $('detail-banner').style.backgroundImage = `url('${IMG}w1280${data.backdrop_path}')`;
        const overview = sData.overview || data.overview;
        if (overview) { $('detail-overview').textContent = overview; $('detail-overview-sec').hidden = false; }
        const cast = (sData.credits?.cast?.length ? sData.credits.cast : data.credits?.cast || []).slice(0, 8);
        if (cast.length) {
            $('detail-cast').innerHTML = cast.map(p => `<a class="cast-item" href="#/search/${enc(p.name || '')}">${p.profile_path ? `<img src="${IMG}w185${esc(p.profile_path)}" class="cast-photo" alt="" loading="lazy">` : `<div class="cast-photo cast-noimg">${esc((p.name || '?').charAt(0))}</div>`}<div class="cast-name">${esc(p.name)}</div><div class="cast-char">${esc(p.character)}</div></a>`).join('');
            $('detail-cast-sec').hidden = false;
        }
    } catch (e) { /* 상세 정보는 없어도 기록은 표시 */ }
}
function hideDetail() {
    if ($('detail-modal').style.display === 'flex') showModal('detail-modal', false);
    currentDetailId = null;
}
function closeDetail() {
    if (detailFromApp) { history.back(); return; }
    detailFromApp = true;
    history.replaceState(null, '', lastViewHash);
    onRoute();
    const r = parseRoute();
    document.title = TITLES[r.seg[0]] ? `${TITLES[r.seg[0]]} | Films.` : 'Films. | 나의 영화 기록';
}

/* ---------- 달력 ---------- */
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const isoOf = (y, m, d) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const parseDate = v => {
    const x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || '');
    if (!x) return null;
    const d = new Date(+x[1], +x[2] - 1, +x[3]);
    return d.getMonth() === +x[2] - 1 ? d : null;
};
const isoFrom = d => isoOf(d.getFullYear(), d.getMonth(), d.getDate());
function setDate(id, value) {
    $(id).value = value || '';
    const d = parseDate(value);
    $(`${id}-btn`).querySelector('.date-text').textContent = d ? `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEK[d.getDay()]}요일` : (value || '날짜 선택');
}
const calBox = $('cal'), calScrim = $('cal-scrim');
let calState = null;
const calArrow = dir => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${dir < 0 ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'}"/></svg>`;
function calHead(title, label, unit) {
    return `<div class="cal-head"><button type="button" class="cal-title" data-cal-title aria-label="${label}">${title}<span aria-hidden="true">▾</span></button>
        <button type="button" class="cal-nav" data-cal-move="-1" aria-label="이전 ${unit}">${calArrow(-1)}</button><button type="button" class="cal-nav" data-cal-move="1" aria-label="다음 ${unit}">${calArrow(1)}</button></div>`;
}
function renderCal(focusDay = false) {
    const { y, m, mode, cursor, id } = calState;
    if (mode === 'months') {
        const picked = parseDate($(id).value);
        calBox.innerHTML = calHead(`${y}년`, '날짜 보기로 돌아가기', '해') + `<div class="cal-months">${Array.from({ length: 12 }, (_, i) => `<button type="button" class="cal-month ${picked && picked.getFullYear() === y && picked.getMonth() === i ? 'on' : ''}" data-cal-month="${i}">${i + 1}월</button>`).join('')}</div>`;
        calBox.querySelector('.cal-month.on, .cal-month').focus();
        return;
    }
    const first = new Date(y, m, 1).getDay(), last = new Date(y, m + 1, 0).getDate(), now = today(), value = $(id).value;
    let cells = '';
    for (let i = 0; i < first; i++) cells += '<span class="cal-blank"></span>';
    for (let d = 1; d <= last; d++) {
        const iso = isoOf(y, m, d), wd = new Date(y, m, d).getDay();
        cells += `<button type="button" class="cal-day ${wd === 0 ? 'sun' : wd === 6 ? 'sat' : ''} ${iso === value ? 'on' : ''} ${iso === now ? 'today' : ''}" data-cal-day="${iso}" tabindex="${iso === cursor ? 0 : -1}" aria-label="${m + 1}월 ${d}일 ${WEEK[wd]}요일"${iso === value ? ' aria-pressed="true"' : ''}${iso === now ? ' aria-current="date"' : ''}>${d}</button>`;
    }
    calBox.innerHTML = calHead(`${y}년 ${m + 1}월`, '연도와 월 고르기', '달')
        + `<div class="cal-week" aria-hidden="true">${WEEK.map((w, i) => `<span class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</span>`).join('')}</div><div class="cal-days">${cells}</div>`
        + '<div class="cal-foot"><button type="button" class="cal-today" data-cal-today>오늘</button></div>';
    if (focusDay) calBox.querySelector(`[data-cal-day="${cursor}"]`)?.focus();
}
function placeCal() {
    if (!calState) return;
    calBox.style.left = calBox.style.top = '';
    if (matchMedia('(max-width: 600px)').matches) return;
    const r = $(`${calState.id}-btn`).getBoundingClientRect(), h = calBox.offsetHeight, w = calBox.offsetWidth;
    const below = r.bottom + 6 + h <= innerHeight - 8;
    const top = below ? r.bottom + 6 : r.top - h - 6;
    calBox.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    calBox.style.top = `${Math.max(8, Math.min(top, innerHeight - h - 8))}px`;
}
function openCal(id) {
    const d = parseDate($(id).value) || new Date();
    calState = { id, y: d.getFullYear(), m: d.getMonth(), cursor: isoFrom(d), mode: 'days' };
    calBox.hidden = false; calScrim.hidden = false;
    $(`${id}-btn`).setAttribute('aria-expanded', 'true');
    renderCal(); placeCal();
    calBox.querySelector(`[data-cal-day="${calState.cursor}"]`)?.focus();
}
function closeCal(returnFocus = true) {
    if (!calState) return;
    const btn = $(`${calState.id}-btn`);
    btn.setAttribute('aria-expanded', 'false');
    calState = null; calBox.hidden = true; calScrim.hidden = true; calBox.innerHTML = '';
    if (returnFocus) btn.focus();
}
function calGo(date) {
    calState.y = date.getFullYear(); calState.m = date.getMonth(); calState.cursor = isoFrom(date);
    renderCal(true); placeCal();
}
function calMoveMonth(n) {
    const c = parseDate(calState.cursor), target = new Date(calState.y, calState.m + n, 1);
    target.setDate(Math.min(c.getDate(), new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()));
    calState.y = target.getFullYear(); calState.m = target.getMonth(); calState.cursor = isoFrom(target);
    renderCal(); placeCal();
}
function pickDate(iso) { setDate(calState.id, iso); closeCal(); }
calBox.addEventListener('click', e => {
    const day = e.target.closest('[data-cal-day]');
    if (day) { pickDate(day.dataset.calDay); return; }
    if (e.target.closest('[data-cal-today]')) { pickDate(today()); return; }
    const move = e.target.closest('[data-cal-move]');
    if (move) {
        const n = Number(move.dataset.calMove);
        if (calState.mode === 'months') { calState.y += n; renderCal(); calBox.querySelector(`[data-cal-move="${n}"]`).focus(); }
        else { calMoveMonth(n); calBox.querySelector(`[data-cal-move="${n}"]`).focus(); }
        return;
    }
    if (e.target.closest('[data-cal-title]')) {
        calState.mode = calState.mode === 'days' ? 'months' : 'days';
        renderCal(calState.mode === 'days'); placeCal();
        return;
    }
    const month = e.target.closest('[data-cal-month]');
    if (month) {
        calState.mode = 'days'; calState.m = Number(month.dataset.calMonth);
        const day1 = Math.min(parseDate(calState.cursor).getDate(), new Date(calState.y, calState.m + 1, 0).getDate());
        calState.cursor = isoOf(calState.y, calState.m, day1);
        renderCal(true); placeCal();
    }
});
document.addEventListener('click', e => {
    const trigger = e.target.closest?.('[data-date-for]');
    if (calState) {
        if (calBox.contains(e.target)) return;
        e.stopPropagation(); e.preventDefault();
        closeCal(!trigger);
        return;
    }
    if (trigger) { e.stopPropagation(); openCal(trigger.dataset.dateFor); }
}, true);
document.addEventListener('keydown', e => {
    if (!calState) return;
    if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); closeCal(); return; }
    if (e.key === 'Tab') {
        const items = [...calBox.querySelectorAll('button:not([tabindex="-1"])')];
        const i = items.indexOf(document.activeElement);
        e.preventDefault();
        items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
        return;
    }
    if (calState.mode !== 'days' || !document.activeElement?.dataset?.calDay) return;
    const c = parseDate(calState.cursor), step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step) { e.preventDefault(); c.setDate(c.getDate() + step); calGo(c); }
    else if (e.key === 'Home') { e.preventDefault(); c.setDate(c.getDate() - c.getDay()); calGo(c); }
    else if (e.key === 'End') { e.preventDefault(); c.setDate(c.getDate() + 6 - c.getDay()); calGo(c); }
    else if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); calMoveMonth((e.key === 'PageUp' ? -1 : 1) * (e.shiftKey ? 12 : 1)); calBox.querySelector(`[data-cal-day="${calState.cursor}"]`)?.focus(); }
}, true);
window.addEventListener('resize', placeCal);
document.addEventListener('scroll', placeCal, true);

/* ---------- 별점 입력 ---------- */
const STAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z"/></svg>';
function paintStars(pick, v) {
    pick.querySelectorAll('.sp-star').forEach((el, i) => { el.querySelector('.sp-fill').style.width = `${v >= i + 1 ? 100 : v >= i + 0.5 ? 50 : 0}%`; });
    pick.querySelector('.sp-val').textContent = v ? Number(v).toFixed(1) : '선택';
    pick.classList.toggle('empty', !v);
}
function setRating(id, value) {
    const v = parseFloat(value);
    const ok = !Number.isNaN(v) && v >= 0.5 && v <= 5;
    $(id).value = ok ? String(Math.round(v * 2) / 2) : '';
    const pick = document.querySelector(`[data-rate-for="${id}"]`);
    const cur = ok ? Math.round(v * 2) / 2 : 0;
    pick.querySelectorAll('[data-rate]').forEach(b => {
        const on = Number(b.dataset.rate) === cur;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = on || (!cur && b.dataset.rate === '0.5') ? 0 : -1;
    });
    paintStars(pick, cur);
}
document.querySelectorAll('.star-pick').forEach(pick => {
    pick.innerHTML = [1, 2, 3, 4, 5].map(i => `<span class="sp-star">${STAR_SVG}<span class="sp-fill">${STAR_SVG}</span><button type="button" role="radio" data-rate="${i - 0.5}" aria-label="${i - 0.5}점"></button><button type="button" role="radio" data-rate="${i}" aria-label="${i}.0점"></button></span>`).join('') + '<span class="sp-val" aria-hidden="true"></span>';
    const id = pick.dataset.rateFor;
    pick.addEventListener('click', e => { const b = e.target.closest('[data-rate]'); if (b) { setRating(id, b.dataset.rate); b.focus(); } });
    pick.addEventListener('pointerover', e => { const b = e.target.closest('[data-rate]'); if (b && e.pointerType === 'mouse') paintStars(pick, Number(b.dataset.rate)); });
    pick.addEventListener('pointerleave', () => paintStars(pick, parseFloat($(id).value) || 0));
    pick.addEventListener('keydown', e => {
        const step = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 }[e.key];
        if (!step && e.key !== 'Home' && e.key !== 'End') return;
        e.preventDefault();
        const cur = parseFloat($(id).value) || 0;
        const next = e.key === 'Home' ? 0.5 : e.key === 'End' ? 5 : Math.min(5, Math.max(0.5, cur + step));
        setRating(id, next);
        pick.querySelector(`[data-rate="${next}"]`).focus();
    });
    setRating(id, '');
});

/* ---------- 볼 수 있는 OTT (TMDB, JustWatch 제공) ---------- */
const ottCache = new Map();
const OTT_TTL = 12 * 3600 * 1000;
function loadOtt(m) {
    const type = m.media_type === 'tv' ? 'tv' : 'movie', key = `ott:${type}:${m.tmdb_id}`;
    if (ottCache.has(key)) return ottCache.get(key);
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(key) || 'null'); } catch { saved = null; }
    const job = saved && Date.now() - saved.t < OTT_TTL ? Promise.resolve(saved.d)
        : fetch(`https://api.themoviedb.org/3/${type}/${m.tmdb_id}/watch/providers?api_key=${TMDB_API_KEY}`).then(res => res.json()).then(j => {
            const kr = j?.results?.KR || {};
            const d = { link: kr.link || '', flat: (kr.flatrate || []).sort((a, b) => a.display_priority - b.display_priority).map(p => ({ name: p.provider_name, logo: p.logo_path })), other: !!((kr.rent || []).length || (kr.buy || []).length) };
            try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d })); } catch { /* 저장 공간 없음 */ }
            return d;
        }).catch(() => null);
    ottCache.set(key, job);
    return job;
}
const ottLogo = p => `<img src="https://image.tmdb.org/t/p/w92${esc(p.logo)}" alt="${esc(p.name)}" title="${esc(p.name)}" loading="lazy">`;
function fillOttCards() {
    document.querySelectorAll('[data-ott-card]').forEach(async el => {
        const m = findDoc(el.dataset.ottCard);
        const d = m && await loadOtt(m);
        if (d && d.flat.length) { el.innerHTML = d.flat.slice(0, 3).map(ottLogo).join(''); el.setAttribute('aria-label', `${d.flat.map(p => p.name).join(', ')}에서 볼 수 있음`); }
    });
}
async function fillOttDetail(m) {
    const d = await loadOtt(m);
    const el = document.querySelector(`[data-ott-detail="${m.id}"]`);
    if (!el) return;
    // JustWatch(TMDB)는 한국에서 쿠팡플레이를 추적하지 않아 항상 빠진다 → 키노라이츠 검색으로 안내
    const note = `<span class="ott-note">쿠팡플레이는 자동으로 확인되지 않아요 · <a href="https://kinolights.com/search?keyword=${enc(m.title || '')}" target="_blank" rel="noopener">키노라이츠에서 확인</a></span>`;
    if (!d) { el.innerHTML = `정보를 불러오지 못했습니다${note}`; return; }
    const body = d.flat.length ? `<span class="ott-list">${d.flat.map(p => `<span class="ott-item">${ottLogo(p)}${esc(p.name)}</span>`).join('')}</span>`
        : (d.other ? '구독 서비스에는 없고 대여·구매만 가능' : '확인된 국내 서비스 없음');
    el.innerHTML = `${body}${d.link ? ` <a class="ott-source" href="${esc(d.link)}" target="_blank" rel="noopener">JustWatch</a>` : ''}${note}`;
}

/* ---------- 언어: TMDB에서 그 나라 제목과 감독 이름 받아오기 ---------- */
async function localizeNames() {
    if (LANG === 'ko' || !window.I18N) return;
    const KEY = `films-names-${LANG}`, TTL = 30 * 864e5, now = Date.now();
    const HANGUL = /[가-힣]/;
    let cache = {};
    try { cache = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { cache = {}; }
    const keyOf = m => `${m.media_type === 'tv' ? 'tv' : 'movie'}/${m.tmdb_id}`;
    const apply = () => {
        const map = {};
        docs.forEach(m => {
            const c = cache[keyOf(m)];
            if (!c) return;
            if (c.t && m.title) map[m.title] = m.season ? (LANG === 'ja' ? `${c.t} シーズン${m.season}` : `${c.t} Season ${m.season}`) : c.t;
            const ko = directorsOf(m), loc = c.d || [];
            if (!ko.length || !loc.length) return;
            if (ko.length === loc.length) ko.forEach((k, i) => { map[k] = loc[i]; });
            else { map[String(m.director)] = loc.join(', '); if (ko.length === 1) map[ko[0]] = loc.join(', '); }
        });
        window.I18N.addNames(map);
    };
    apply();
    const get = (m, lang) => fetch(`https://api.themoviedb.org/3/${keyOf(m)}?api_key=${TMDB_API_KEY}&language=${lang}&append_to_response=credits`).then(r => r.json());
    const todo = docs.filter(m => m.tmdb_id && !(cache[keyOf(m)] && now - cache[keyOf(m)].ts < TTL));
    for (let i = 0; i < todo.length; i += 8) {
        await Promise.all(todo.slice(i, i + 8).map(async m => {
            try {
                const tv = m.media_type === 'tv';
                let j = await get(m, window.I18N.tmdbLang);
                let t = tv ? j.name : j.title;
                if (!t || HANGUL.test(t)) { const e = await get(m, 'en-US'); t = (tv ? e.name : e.title) || t; }
                const d = tv ? (j.created_by || []).map(p => p.name) : (j.credits?.crew || []).filter(c => c.job === 'Director').map(c => c.name);
                cache[keyOf(m)] = { t: t && !HANGUL.test(t) ? t : '', d: d.filter(x => !HANGUL.test(x)), ts: now };
            } catch (e) { /* 이번엔 건너뛰기 */ }
        }));
        apply();
    }
    try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch (e) { /* 저장 공간 없음 */ }
}

/* ---------- 관리자: 등록 · 수정 ---------- */
function setFormMode(mode) {
    form.mode = mode;
    document.querySelectorAll('#movie-modal .log-only').forEach(el => { el.hidden = mode === 'watchlist'; });
}
function openForm(mode, id = null) {
    const m = id ? findDoc(id) : null;
    form = { mode, id, pick: {} };
    setFormMode(mode);
    $('search-result-overlay').style.display = 'none';
    const editing = !!m && mode !== 'convert';
    $('modal-title').textContent = mode === 'watchlist' ? (editing ? '보고 싶은 영화 수정' : '보고 싶은 영화 추가') : mode === 'convert' ? '본 영화로 기록' : editing ? '기록 수정' : '영화 기록';
    $('input-title').value = m?.title || '';
    $('input-region').value = m?.region || '한국';
    $('input-genre').value = m?.genre || '';
    $('input-director').value = m?.director || '';
    $('input-year').value = m?.year || '';
    setRating('input-rating', m && !isWatchlist(m) ? m.rating : '');
    setDate('input-watchDate', m?.watchDate || today());
    $('input-memo').value = m?.memo || '';
    $('btn-delete').hidden = !editing;
    $('btn-delete').textContent = mode === 'watchlist' ? '목록에서 제거' : '삭제';
    showModal('movie-modal', true);
}
const closeForm = () => showModal('movie-modal', false);

function findDuplicate(title, year, tmdbId, season = null) {
    return docs.find(m => m.id !== form.id && ((tmdbId && Number(m.tmdb_id) === Number(tmdbId) && (m.season ?? null) === (season ?? null)) || (norm(m.title) === norm(title) && (!year || !m.year || Number(m.year) === Number(year)))));
}
async function saveFilm() {
    const title = $('input-title').value.trim();
    const year = parseInt($('input-year').value, 10);
    const existing = form.id ? findDoc(form.id) : null;
    const tmdbId = form.pick.tmdb_id ?? existing?.tmdb_id ?? null;
    if (!title) { toast('영화 제목을 입력해주세요.'); return; }
    const payload = {
        title, region: $('input-region').value, genre: $('input-genre').value.trim(), director: $('input-director').value.trim(),
        year: Number.isNaN(year) ? null : year,
        poster_path: form.pick.poster_path ?? existing?.poster_path ?? null,
        tmdb_id: tmdbId ? Number(tmdbId) : null,
        media_type: form.pick.media_type ?? existing?.media_type ?? 'movie'
    };
    if (form.pick.cast) payload.cast = form.pick.cast;
    if (form.pick.tmdb_id) payload.season = form.pick.season ?? null;
    const season = form.pick.tmdb_id ? payload.season : (existing?.season ?? null);
    if (form.mode === 'watchlist') {
        payload.status = 'watchlist';
        if (!existing) payload.addedDate = today();
    } else {
        const rating = parseFloat($('input-rating').value);
        const watchDate = $('input-watchDate').value;
        if (Number.isNaN(year)) { toast('개봉 연도를 입력해주세요.'); return; }
        if (Number.isNaN(rating) || rating < 0.5 || rating > 5 || rating * 2 !== Math.round(rating * 2)) { toast('평점을 골라주세요.'); return; }
        if (!watchDate) { toast('본 날짜를 골라주세요.'); return; }
        Object.assign(payload, { rating, watchDate, memo: $('input-memo').value });
        if (form.mode === 'convert') payload.status = 'watched';
    }
    if (!form.id) {
        const dup = findDuplicate(title, payload.year, tmdbId, season);
        if (dup && form.mode === 'watchlist') { toast(isWatchlist(dup) ? '이미 보고 싶은 영화에 있습니다.' : '이미 본 영화로 기록되어 있습니다.'); return; }
        if (dup && isWatchlist(dup)) { form.id = dup.id; form.mode = 'convert'; payload.status = 'watched'; }
        else if (dup) {
            if (confirm(`'${dup.title}'은(는) 이미 기록된 영화입니다.\n재관람 기록으로 추가할까요?`)) { closeForm(); openRewatch(dup.id, { date: payload.watchDate, rating: payload.rating, memo: payload.memo }); }
            return;
        }
    }
    const btn = $('btn-save'); btn.textContent = 'Saving...'; btn.disabled = true;
    try {
        if (form.id) {
            await updateDoc(doc(db, COLLECTION, form.id), payload);
            Object.assign(findDoc(form.id), payload);
        } else {
            const ref = await addDoc(collection(db, COLLECTION), payload);
            docs.push({ ...payload, id: ref.id });
        }
        closeForm(); refresh(); toast('저장했습니다.');
    } catch (e) { toast('저장하지 못했습니다. 로그인 상태를 확인해주세요.'); }
    finally { btn.textContent = 'Save'; btn.disabled = false; }
}
async function deleteFilm() {
    const m = findDoc(form.id);
    if (!m) return;
    if (!confirm(`'${m.title}' 기록을 삭제할까요?\n삭제하면 되돌릴 수 없습니다.`)) return;
    try {
        await deleteDoc(doc(db, COLLECTION, m.id));
        docs = docs.filter(x => x.id !== m.id);
        closeForm();
        if (currentDetailId === m.id) { hideDetail(); history.replaceState(null, '', lastViewHash); }
        refresh(); toast('삭제했습니다.');
    } catch (e) { toast('삭제하지 못했습니다. 로그인 상태를 확인해주세요.'); }
}

function openRewatch(id, preset = {}, edit = null) {
    rewatchId = id; rewatchEdit = edit;
    const m = findDoc(id);
    const views = viewingsOf(m);
    const target = edit === null ? null : views.find(v => (edit === 'first' ? v.first : v.idx === edit));
    const round = target ? views.indexOf(target) + 1 : 0;
    $('rewatch-title').textContent = target ? `${m.title} ${round}회차 수정` : `${m.title} 다시 본 기록`;
    document.querySelector('label[for=rewatch-date-btn]').textContent = target ? '관람 날짜' : '다시 본 날짜';
    $('rewatch-rating-label').textContent = target ? '평점' : '이번 평점';
    document.querySelector('label[for=rewatch-memo]').textContent = target ? '감상 (선택)' : '이번 감상 (선택)';
    setDate('rewatch-date', target ? target.date : (preset.date || today()));
    setRating('rewatch-rating', target ? target.rating : (preset.rating ?? m.rating ?? ''));
    $('rewatch-memo').value = target ? target.memo : (preset.memo || '');
    $('rewatch-update').checked = target ? (round === views.length && target.rating === num(m.rating)) : true;
    showModal('rewatch-modal', true);
}
async function saveRewatch() {
    const m = findDoc(rewatchId);
    const date = $('rewatch-date').value, rating = parseFloat($('rewatch-rating').value), memo = $('rewatch-memo').value.trim();
    if (!m || !date) { toast('날짜를 골라주세요.'); return; }
    if (Number.isNaN(rating) || rating < 0.5 || rating > 5 || rating * 2 !== Math.round(rating * 2)) { toast('평점을 골라주세요.'); return; }
    const useAsMain = $('rewatch-update').checked;
    const payload = {};
    if (rewatchEdit === 'first') {
        payload.watchDate = date;
        payload.memo = String(m.memo || '').includes('#추천') ? `${memo} #추천`.trim() : memo;
        if (useAsMain) payload.rating = rating;
        if (m.originalRating != null || !useAsMain) payload.originalRating = rating;
    } else {
        const list = Array.isArray(m.rewatches) ? m.rewatches : [];
        payload.rewatches = rewatchEdit === null ? [...list, { date, rating, memo }] : list.map((r, i) => (i === rewatchEdit ? { ...r, date, rating, memo } : r));
        if (useAsMain && rating !== num(m.rating)) { payload.originalRating = m.originalRating ?? num(m.rating); payload.rating = rating; }
    }
    try {
        await updateDoc(doc(db, COLLECTION, m.id), payload);
        Object.assign(m, payload);
        showModal('rewatch-modal', false); refresh(); toast(rewatchEdit === null ? '재관람을 기록했습니다.' : '회차 기록을 수정했습니다.');
    } catch (e) { toast('저장하지 못했습니다. 로그인 상태를 확인해주세요.'); }
}
async function deleteRewatch(idx) {
    const m = findDoc(currentDetailId);
    if (!m || !confirm('이 재관람 기록을 삭제할까요?')) return;
    const rewatches = m.rewatches.filter((_, i) => i !== idx);
    try { await updateDoc(doc(db, COLLECTION, m.id), { rewatches }); m.rewatches = rewatches; showDetail(m.id); refresh(); }
    catch (e) { toast('삭제하지 못했습니다.'); }
}

/* ---------- TMDB 검색 ---------- */
function getSpaceVariations(str) {
    if (str.includes(' ') || str.length < 3 || str.length > 8) return [];
    const cuts = { 3: [1, 2], 4: [2, 1, 3], 5: [2, 3], 6: [2, 3, 4], 7: [3, 4], 8: [4] }[str.length];
    return cuts.map(c => `${str.slice(0, c)} ${str.slice(c)}`);
}
function mapCountryToRegion(movie) {
    let codes = [];
    if (Array.isArray(movie.origin_country)) codes = codes.concat(movie.origin_country);
    if (Array.isArray(movie.production_countries)) codes = codes.concat(movie.production_countries.map(c => c.iso_3166_1));
    if (!codes.length) return '';
    const WESTERN = ['US', 'GB', 'FR', 'DE', 'IT', 'ES', 'CA', 'AU', 'NZ', 'IE', 'AT', 'BE', 'CH', 'DK', 'FI', 'GR', 'IS', 'LU', 'NL', 'NO', 'PT', 'SE', 'PL', 'CZ', 'HU'];
    if (codes.includes('KR')) return '한국';
    if (codes.includes('JP')) return '일본';
    if (codes.includes('HK')) return '홍콩';
    return codes.some(c => WESTERN.includes(c)) ? '서양' : '기타';
}
function tmdbItem(posterPath, title, meta) {
    const item = document.createElement('button');
    item.type = 'button'; item.className = 'tmdb-item'; item.style.cssText = 'width:100%;text-align:left;font:inherit;color:inherit;';
    item.innerHTML = `<img src="${esc(poster(posterPath, 'w92'))}" alt="" class="tmdb-poster-small"><div class="tmdb-info-small"><span class="tmdb-item-title-small">${esc(title)}</span><span class="tmdb-item-meta-small">${esc(meta)}</span></div>`;
    return item;
}
const tmdbSearch = q => fetch(`https://api.themoviedb.org/3/search/multi?api_key=${TMDB_API_KEY}&language=ko-KR&query=${enc(q)}&page=1`).then(res => res.json());
async function searchTMDB() {
    const query = $('input-title').value.trim();
    if (!query) return;
    const box = $('tmdb-results-list');
    $('search-result-overlay').style.display = 'flex';
    box.innerHTML = '<div style="color:var(--text-dim); text-align:center; padding:20px;">검색 중입니다</div>';
    try {
        const responses = await Promise.all([query, ...getSpaceVariations(query)].map(tmdbSearch));
        const seen = new Set();
        const unique = responses.flatMap(d => d.results || []).filter(r => (r.media_type === 'movie' || r.media_type === 'tv') && !seen.has(r.id) && seen.add(r.id)).sort((a, b) => b.popularity - a.popularity).slice(0, 10);
        if (!unique.length) { box.innerHTML = '<div style="color:var(--text-dim); text-align:center; padding:20px;">검색 결과가 없습니다.</div>'; return; }
        const detailed = await Promise.all(unique.map(async r => ({ ...(await fetch(`https://api.themoviedb.org/3/${r.media_type}/${r.id}?api_key=${TMDB_API_KEY}&language=ko-KR&append_to_response=credits`).then(res => res.json())), media_type: r.media_type })));
        box.innerHTML = '';
        detailed.forEach(movie => {
            const isTv = movie.media_type === 'tv';
            const title = isTv ? (movie.name || movie.title) : movie.title;
            const year = ((isTv ? movie.first_air_date : movie.release_date) || '').split('-')[0] || '-';
            const director = isTv ? (movie.created_by || []).map(p => p.name).join(', ') || '-' : (movie.credits?.crew || []).find(p => p.job === 'Director')?.name || '-';
            const seasons = isTv ? (movie.seasons || []).filter(s => s.season_number > 0).sort((a, b) => a.season_number - b.season_number) : [];
            const item = tmdbItem(movie.poster_path, title, `${year}, ${director}${isTv ? `, 시리즈${seasons.length > 1 ? ` · 시즌 ${seasons.length}개` : ''}` : ''}`);
            const apply = () => {
                $('input-title').value = title;
                if (year !== '-') $('input-year').value = year;
                if (director !== '-') $('input-director').value = director;
                if (movie.genres?.length) $('input-genre').value = movie.genres[0].name;
                const region = mapCountryToRegion(movie);
                if (region) $('input-region').value = region;
                form.pick = { poster_path: movie.poster_path || null, tmdb_id: movie.id, media_type: isTv ? 'tv' : 'movie', season: null, cast: (movie.credits?.cast || []).slice(0, 12).map(p => p.name).filter(Boolean) };
            };
            const done = () => { $('search-result-overlay').style.display = 'none'; };
            item.addEventListener('click', () => {
                apply();
                if (seasons.length < 2) { done(); return; }
                // 시즌이 여러 개인 시리즈는 시즌을 한 번 더 고른다
                box.innerHTML = '<div style="color:var(--text-dim); font-size:0.9rem; margin-bottom:12px;">시즌을 골라주세요</div>';
                seasons.forEach(s => {
                    const sy = (s.air_date || '').split('-')[0];
                    const label = `${title} 시즌 ${s.season_number}`;
                    const sub = [sy, s.name && !/^시즌\s*\d+$/.test(s.name) ? s.name : '', s.episode_count ? `${s.episode_count}화` : ''].filter(Boolean).join(', ');
                    const btn = tmdbItem(s.poster_path || movie.poster_path, label, sub);
                    btn.addEventListener('click', async () => {
                        $('input-title').value = label;
                        if (sy) $('input-year').value = sy;
                        Object.assign(form.pick, { season: s.season_number, poster_path: s.poster_path || movie.poster_path || null });
                        done();
                        try {
                            const c = await fetch(`https://api.themoviedb.org/3/tv/${movie.id}/season/${s.season_number}/credits?api_key=${TMDB_API_KEY}&language=ko-KR`).then(res => res.json());
                            const cast = (c.cast || []).slice(0, 12).map(p => p.name).filter(Boolean);
                            if (cast.length && form.pick.season === s.season_number) form.pick.cast = cast;
                        } catch (e) { /* 시리즈 전체 출연진 유지 */ }
                    });
                    box.appendChild(btn);
                });
                const whole = tmdbItem(movie.poster_path, `${title} (시즌 구분 없이)`, '시리즈 전체로 기록');
                whole.addEventListener('click', done);
                box.appendChild(whole);
            });
            box.appendChild(item);
        });
    } catch (e) { box.innerHTML = '<div style="color:#e0827e; text-align:center; padding:20px;">검색 중 오류가 발생했습니다.</div>'; }
}

/* ---------- 관리자 도구 ---------- */
async function fillCast() {
    const targets = docs.filter(m => m.tmdb_id && !Array.isArray(m.cast));
    if (!targets.length) { toast('모든 영화의 출연진이 저장되어 있습니다.'); return; }
    if (!confirm(`${targets.length}편의 출연진을 저장할까요? 배우 이름 검색에 사용됩니다.`)) return;
    let done = 0;
    for (const m of targets) {
        try {
            const type = m.media_type === 'tv' ? 'tv' : 'movie';
            const data = await fetch(`https://api.themoviedb.org/3/${type}/${m.tmdb_id}/credits?api_key=${TMDB_API_KEY}&language=ko-KR`).then(res => res.json());
            const cast = (data.cast || []).slice(0, 12).map(p => p.name).filter(Boolean);
            await updateDoc(doc(db, COLLECTION, m.id), { cast });
            m.cast = cast; done++;
            if (done % 10 === 0) toast(`출연진 저장 중... ${done}/${targets.length}`);
        } catch (e) { /* 실패한 영화는 다음 실행 때 다시 시도 */ }
    }
    toast(`${done}편의 출연진을 저장했습니다.`);
}
async function autoFixPosters() {
    if (!confirm('포스터를 복구할까요?')) return;
    let count = 0;
    for (const m of docs) {
        if (m.poster_path) continue;
        try {
            const responses = await Promise.all([m.title, ...getSpaceVariations(m.title)].map(tmdbSearch));
            const best = responses.flatMap(d => d.results || []).filter(r => r.poster_path).sort((a, b) => b.popularity - a.popularity)[0];
            if (best) { await updateDoc(doc(db, COLLECTION, m.id), { poster_path: best.poster_path }); m.poster_path = best.poster_path; count++; }
        } catch (e) { /* 다음 영화 계속 */ }
    }
    refresh(); toast(`포스터 ${count}편을 복구했습니다.`);
}
async function matchTmdbIds() {
    if (!confirm('TMDB와 연결할까요? 줄거리와 출연진을 보여주는 데 필요합니다.')) return;
    let count = 0; const failed = [];
    for (const m of docs) {
        if (m.tmdb_id) continue;
        try {
            const responses = await Promise.all([m.title, ...getSpaceVariations(m.title)].map(tmdbSearch));
            const all = responses.flatMap(d => d.results || []).filter(r => r.media_type === 'movie' || r.media_type === 'tv').sort((a, b) => b.popularity - a.popularity);
            const yearOf = x => parseInt((x.release_date || x.first_air_date || '').split('-')[0], 10);
            const best = all.find(x => Math.abs(yearOf(x) - m.year) <= 1) || all[0];
            if (!best) { failed.push(m.title); continue; }
            const changes = { tmdb_id: best.id, media_type: best.media_type };
            if (!m.poster_path && best.poster_path) changes.poster_path = best.poster_path;
            await updateDoc(doc(db, COLLECTION, m.id), changes);
            Object.assign(m, changes); count++;
        } catch (e) { failed.push(m.title); }
    }
    alert(`${count}편을 연결했습니다.${failed.length ? `\n연결 실패: ${failed.join(', ')}` : ''}`);
}
async function cleanupData() {
    if (!confirm('데이터를 정리할까요? 제목의 따옴표를 지우고 장르와 감독 표기를 통일합니다.')) return;
    const GENRE_FIX = { '드라마/코미디': '코미디/드라마', '로맨틱코미디': '코미디/로맨스' };
    const DIRECTOR_FIX = { '만약에 우리': '김도영', '신의 한 수': '조범구', '신의 한 수: 귀수편': '리건' };
    let fixed = 0;
    for (const m of films()) {
        const changes = {};
        const clean = (m.title || '').replace(/^["\s]+|["\s]+$/g, '');
        if (clean && clean !== m.title) changes.title = clean;
        if (m.recommended === undefined) changes.recommended = false;
        if (GENRE_FIX[m.genre]) changes.genre = GENRE_FIX[m.genre];
        if (DIRECTOR_FIX[clean]) changes.director = DIRECTOR_FIX[clean];
        if (Object.keys(changes).length) { await updateDoc(doc(db, COLLECTION, m.id), changes); Object.assign(m, changes); fixed++; }
    }
    refresh(); toast(`${fixed}편을 정리했습니다.`);
}

/* ---------- 이벤트 ---------- */
const ACTIONS = {
    'to-top': () => window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }),
    'log-film': () => openForm('log'),
    'add-watchlist': () => openForm('watchlist'),
    'fill-cast': fillCast, 'fix-posters': autoFixPosters, 'match-ids': matchTmdbIds, cleanup: cleanupData,
    logout: async () => { if (confirm('로그아웃할까요?')) await signOut(auth); },
    'open-login': () => showModal('login-modal', true),
    'close-login': () => showModal('login-modal', false),
    'close-detail': closeDetail,
    'close-form': closeForm,
    'close-rewatch': () => showModal('rewatch-modal', false),
    'close-search': () => { $('search-result-overlay').style.display = 'none'; },
    'tmdb-search': searchTMDB,
    'save-film': saveFilm, 'delete-film': deleteFilm,
    'save-rewatch': saveRewatch,
    'open-rewatch': () => openRewatch(currentDetailId),
    convert: () => openForm('convert', currentDetailId),
    'copy-link': async () => {
        const url = location.href;
        try { await navigator.clipboard.writeText(url); toast('링크를 복사했습니다.'); }
        catch (e) { prompt('아래 링크를 복사하세요.', url); }
    }
};
document.addEventListener('click', e => {
    const menu = $('user-menu');
    if (e.target.closest('#nav-user-name')) { menu.classList.toggle('open'); return; }
    if (!e.target.closest('.dropdown-content')) menu.classList.remove('open');

    const edit = e.target.closest('[data-edit]');
    if (edit) { e.preventDefault(); const m = findDoc(edit.dataset.edit); openForm(isWatchlist(m) ? 'watchlist' : 'log', m.id); return; }
    const editRound = e.target.closest('[data-edit-rewatch]');
    if (editRound) { const v = editRound.dataset.editRewatch; openRewatch(currentDetailId, {}, v === 'first' ? 'first' : Number(v)); return; }
    const aiAdd = e.target.closest('[data-ai-add]');
    if (aiAdd) { if (isAdmin) addFromAi(aiAdd.dataset.aiAdd); return; }
    const del = e.target.closest('[data-del-rewatch]');
    if (del) { deleteRewatch(Number(del.dataset.delRewatch)); return; }
    const stackBtn = e.target.closest('[data-stack]');
    if (stackBtn) { const i = Number(stackBtn.dataset.stack); stackOpen = stackOpen === i ? -1 : i; $('my-dirs').innerHTML = dirsHTML(); return; }
    const viewBtn = e.target.closest('[data-list-mode]');
    if (viewBtn) {
        phoneList = viewBtn.dataset.listMode !== 'grid';
        try { localStorage.setItem(LIST_KEY, phoneList ? 'list' : 'grid'); } catch (err) {}
        const y = scrollY; renderView(parseRoute()); scrollTo(0, y);
        return;
    }
    const mBar = e.target.closest('[data-month]');
    if (mBar && statMonths[mBar.dataset.month]) {
        document.querySelectorAll('[data-month]').forEach(b => { const on = b === mBar; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
        $('m-month-films').innerHTML = monthFilmsHTML(statMonths[mBar.dataset.month]);
        return;
    }
    const car = e.target.closest('[data-car]');
    if (car) { moveCarousel(car.dataset.car, Number(car.dataset.dir)); return; }
    const heroBtn = e.target.closest('[data-hero]');
    if (heroBtn) { goHero(heroIndex + Number(heroBtn.dataset.hero)); return; }
    const dot = e.target.closest('[data-hero-go]');
    if (dot) { goHero(Number(dot.dataset.heroGo)); return; }
    const act = e.target.closest('[data-action]');
    if (act && ACTIONS[act.dataset.action]) { menu.classList.remove('open'); ACTIONS[act.dataset.action](); return; }
    if (e.target.id === 'detail-modal') closeDetail();
    else if (e.target.id === 'login-modal') showModal('login-modal', false);
    else if (e.target.id === 'search-result-overlay') e.target.style.display = 'none';
});
document.addEventListener('change', e => {
    const sel = e.target.closest('select[data-param]');
    if (!sel) return;
    const r = parseRoute();
    const params = { ...r.params, [sel.dataset.param]: sel.value, p: '' };
    location.hash = hashOf(r.seg.join('/') || 'all', params);
});
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
        if ($('search-result-overlay').style.display === 'flex') $('search-result-overlay').style.display = 'none';
        else if ($('rewatch-modal').style.display === 'flex') showModal('rewatch-modal', false);
        else if ($('movie-modal').style.display === 'flex') closeForm();
        else if ($('login-modal').style.display === 'flex') showModal('login-modal', false);
        else if ($('detail-modal').style.display === 'flex') closeDetail();
        $('user-menu').classList.remove('open');
    }
    if (e.key === 'Enter' && e.target.id === 'input-title') { e.preventDefault(); searchTMDB(); }
});
$('login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const email = $('login-email').value, password = $('login-password').value;
    if (!email || !password) return;
    try { await signInWithEmailAndPassword(auth, email, password); showModal('login-modal', false); $('login-password').value = ''; }
    catch (err) { toast('로그인에 실패했습니다.'); }
});

let searchTimer;
function runSearch(value) {
    const q = value.trim();
    const onSearch = parseRoute().seg[0] === 'search';
    if (!q) { if (onSearch) location.hash = '#/'; return; }
    const target = `#/search/${enc(q)}`;
    if (onSearch) { history.replaceState(null, '', target); onRoute(); }
    else location.hash = target;
}
$('local-search-input').addEventListener('input', e => { clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch(e.target.value), 220); });
$('local-search-input').addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(searchTimer); runSearch(e.target.value); e.target.blur(); } });

const tip = $('chart-tip');
document.addEventListener('mousemove', e => {
    const t = e.target.closest?.('[data-tip]');
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.dataset.tip; tip.hidden = false;
    const x = Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8);
    tip.style.left = `${Math.max(8, x)}px`; tip.style.top = `${Math.max(8, e.clientY - 38)}px`;
});
window.addEventListener('scroll', () => { $('main-header').classList.toggle('scrolled', window.scrollY > 60); tip.hidden = true; }, { passive: true });
PHONE_MQ.addEventListener('change', () => { if (dataReady) renderView(parseRoute()); });
matchMedia('(max-width: 800px)').addEventListener('change', () => { if ($('my-dirs')) $('my-dirs').innerHTML = dirsHTML(); });
window.addEventListener('hashchange', onRoute);

function applyAuthUI() {
    const nameBtn = $('nav-user-name');
    nameBtn.hidden = !isAdmin;
    nameBtn.innerHTML = '<span class="user-label">cheezetomato</span><span class="user-short">관리</span> ▾';
    $('secret-login-btn').hidden = isAdmin;
    $('user-menu').classList.toggle('no-dropdown', !isAdmin);
    $('user-menu').classList.remove('open');
}
applyAuthUI();
onAuthStateChanged(auth, user => {
    const was = isAdmin;
    isAdmin = !!user && user.uid === ADMIN_UID;
    try { localStorage.setItem(ADMIN_HINT_KEY, isAdmin ? '1' : '0'); } catch (e) { /* 저장 공간 없음 */ }
    applyAuthUI();
    if (dataReady && was !== isAdmin) quietRefresh();
});

// 지난번 기록을 브라우저에 저장해 두고, 들어오자마자 그걸로 먼저 그린 뒤 Firebase에서 새 기록을 받아 바뀐 게 있을 때만 다시 그린다
const CACHE_KEY = 'films-cache-v1';
function readCache() {
    try { const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); return Array.isArray(c?.docs) && c.docs.length ? c.docs : null; } catch (e) { return null; }
}
function writeCache() {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), docs })); } catch (e) { /* 저장 공간 없음 */ }
}
// 처음 불러오는 동안 지금 주소의 화면 모양을 회색 틀로 먼저 보여준다
function skeletonHTML() {
    const seg = (location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] || '');
    const card = '<div class="sk-card"><div class="sk sk-poster"></div><div class="sk sk-line"></div><div class="sk sk-line"></div></div>';
    const cards = n => Array.from({ length: n }, () => card).join('');
    const row = () => `<section class="section"><div class="section-header"><div class="sk sk-head"></div></div><div class="carousel-container"><div class="sk-row">${cards(7)}</div></div></section>`;
    const label = '<span class="sk-hidden">불러오는 중입니다</span>';
    if (['all', 'rating', 'watchlist', 'search', 'person'].includes(seg)) {
        return `<div class="section" role="status">${label}<div class="sk sk-head" style="width:220px;height:34px;margin-top:40px;"></div><div class="sk sk-line" style="width:60px;margin:12px 0 18px;"></div><div class="movie-grid-wrap">${cards(14)}</div></div>`;
    }
    if (seg === 'stats') {
        return `<div class="section" role="status">${label}<div class="sk sk-head" style="width:240px;height:52px;margin-top:50px;"></div><div class="sk sk-line" style="width:150px;margin:20px 0 34px;"></div><div class="sk" style="height:90px;max-width:620px;"></div><div class="sk" style="height:230px;margin-top:40px;"></div></div>`;
    }
    return `<div role="status">${label}<div class="sk-hero"><div class="hero-content"><div class="sk sk-poster-lg"></div><div class="sk-info"><div class="sk sk-line" style="width:38%;height:46px;"></div><div class="sk sk-line" style="width:52%;"></div><div class="sk sk-line" style="width:66%;"></div></div></div></div>${row()}${row()}</div>`;
}
async function load() {
    const cached = readCache();
    if (cached) {
        docs = cached;
        dataReady = true;
        localizeNames();
        onRoute();
    } else {
        $('main-content').innerHTML = skeletonHTML();
    }
    try {
        const snapshot = await getDocs(collection(db, COLLECTION));
        const fresh = [];
        snapshot.forEach(d => fresh.push({ ...d.data(), id: d.id }));
        const byId = list => [...list].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        const changed = !cached || stableJSON(byId(fresh)) !== stableJSON(byId(cached));
        docs = fresh;
        dataReady = true;
        writeCache();
        if (!cached) { localizeNames(); onRoute(); }
        else if (changed) { localizeNames(); quietRefresh(); }
    } catch (e) {
        if (!cached) $('main-content').innerHTML = '<div class="section"><div class="empty-state" style="color:#e0827e;">데이터를 불러오지 못했습니다. 잠시 후 새로고침해주세요.</div></div>';
    }
}
load();
loadAi();
