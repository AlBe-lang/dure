// 두레 소개 홈페이지
// 움직임: 부드러운 스크롤(Lenis) + 구획마다 고정되는 장면(ScrollTrigger) + 화면에 고정된 3D 모형(three.js).
// 도넛 대신 두레 로고(ㄷ·ㄹ)를 입체로 세웠다. 첫 화면에서는 떨어져 있다가 "왜 두레" 구획에서 맞물린다.
import * as THREE from "three";
import { SHAPE } from "./shape.js";
import { T, UI, LANGS } from "./i18n.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const mobile = () => innerWidth < 768;
const hasLibs = typeof gsap !== "undefined" && typeof ScrollTrigger !== "undefined";

/* ---------- 메뉴 · 탭 · 복사 (움직임과 상관없이 늘 동작) ---------- */
const menu = $("#mobile-menu"), openBtn = $("#open-menu");
const setMenu = (on) => { menu.hidden = !on; openBtn.setAttribute("aria-expanded", on); document.body.style.overflow = on ? "hidden" : ""; };
openBtn.addEventListener("click", () => setMenu(true));
$("#close-menu").addEventListener("click", () => setMenu(false));
addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) setMenu(false); });

const openTab = (name) => {
  $$(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
  $$(".tabpanel").forEach((p) => (p.hidden = p.dataset.panel !== name));
};
$$(".tabs button").forEach((b) => b.addEventListener("click", () => openTab(b.dataset.tab)));
$$("[data-open-tab]").forEach((a) => a.addEventListener("click", () => openTab(a.dataset.openTab)));
$$(".copy").forEach((b) => b.addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(b.previousElementSibling.textContent); b.textContent = UI[lang].copied; setTimeout(() => (b.textContent = UI[lang].copy), 1500); } catch (_) {}
}));

/* ---------- 언어 (한국어 · English · 日本語 · 中文) ---------- */
const KO = {};
$$("[data-i18n]").forEach((el) => (KO[el.dataset.i18n] = el.innerHTML));
const FONTS = {
  en: "family=Caveat:wght@600",
  ja: "family=Noto+Sans+JP:wght@400;700;900&family=Yomogi",
  zh: "family=Noto+Sans+SC:wght@400;700;900&family=Ma+Shan+Zheng",
};
const loadFont = (l) => {
  if (!FONTS[l] || $(`link[data-font="${l}"]`)) return;
  const k = document.createElement("link"); k.rel = "stylesheet"; k.dataset.font = l;
  k.href = `https://fonts.googleapis.com/css2?${FONTS[l]}&display=swap`; document.head.appendChild(k);
};
let lang = "ko";
const store = {
  get: () => { try { return localStorage.getItem("dure-lang"); } catch (_) { return null; } },
  set: (v) => { try { localStorage.setItem("dure-lang", v); } catch (_) {} },
};
function setLang(l, save) {
  if (!UI[l]) l = "ko";
  lang = l; loadFont(l);
  document.documentElement.lang = l;
  $$("[data-i18n]").forEach((el) => { const k = el.dataset.i18n; el.innerHTML = l === "ko" ? KO[k] : (T[l][k] ?? KO[k]); });
  $$(".copy").forEach((b) => (b.textContent = UI[l].copy));
  $("#lang-cur").textContent = LANGS.find((x) => x.id === l).short;
  $("#lang-btn").setAttribute("aria-label", UI[l].lang);
  $$("#lang-list button").forEach((b) => b.setAttribute("aria-current", b.dataset.lang === l));
  document.title = UI[l].title;
  if (save) store.set(l);
  if (typeof ScrollTrigger !== "undefined") requestAnimationFrame(() => ScrollTrigger.refresh());
}
const langList = $("#lang-list"), langBtn = $("#lang-btn");
const showLang = (on) => { langList.hidden = !on; langBtn.setAttribute("aria-expanded", on); };
langBtn.addEventListener("click", (e) => { e.stopPropagation(); showLang(langList.hidden); });
$$("#lang-list button").forEach((b) => b.addEventListener("click", () => { setLang(b.dataset.lang, true); showLang(false); langBtn.focus(); }));
document.addEventListener("click", (e) => { if (!e.target.closest("#lang")) showLang(false); });
addEventListener("keydown", (e) => { if (e.key === "Escape" && !langList.hidden) { showLang(false); langBtn.focus(); } });
const firstLang = store.get() || (navigator.language || "ko").slice(0, 2);
setLang(LANGS.some((x) => x.id === firstLang) ? firstLang : "ko");

/* ---------- 부드러운 스크롤 ---------- */
let lenis = null;
if (!reduced && typeof Lenis !== "undefined") {
  lenis = new Lenis({ lerp: 0.1, duration: 1.5 });
  if (hasLibs) { lenis.on("scroll", ScrollTrigger.update); gsap.ticker.add((t) => lenis.raf(t * 1000)); gsap.ticker.lagSmoothing(0); }
  else { const raf = (t) => { lenis.raf(t); requestAnimationFrame(raf); }; requestAnimationFrame(raf); }
}
const go = (target) => (lenis ? lenis.scrollTo(target, { duration: 1.6 }) : (typeof target === "number" ? window.scrollTo({ top: target, behavior: reduced ? "auto" : "smooth" }) : target.scrollIntoView({ behavior: reduced ? "auto" : "smooth" })));
$$('a[href^="#"]').forEach((a) => a.addEventListener("click", (e) => {
  const t = a.getAttribute("href") === "#top" ? 0 : $(a.getAttribute("href"));
  if (t === null) return;
  e.preventDefault(); setMenu(false); go(t);
}));
$("#scroll-btn").addEventListener("click", () => go($("#flip")));
$("#return-btn").addEventListener("click", () => go(0));

/* 머리: 100px 넘게 내려가면 숨김 / 맨 위로 단추: 위로 올릴 때만 */
let last = 0;
addEventListener("scroll", () => {
  const y = scrollY, max = document.documentElement.scrollHeight - innerHeight;
  $("#header").classList.toggle("is-hidden", y > 100 && menu.hidden);
  $("#return-btn").classList.toggle("is-on", y > innerHeight * 1.75 && y < last && y < max - 10);
  last = y;
}, { passive: true });

/* ---------- 3D 모형 ---------- */
// 움직임을 끈 사람, 라이브러리를 못 받은 경우: 첫 화면의 로고 그림이 그대로 보인다
if (!reduced && hasLibs) start3D();

function start3D() {
  const box = $("#model");
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true }); } catch (_) { return; }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  box.appendChild(renderer.domElement);
  document.documentElement.classList.add("has-3d", "js-anim");
  document.body.classList.add("js-anim");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 100);
  camera.position.z = 9;
  scene.add(new THREE.AmbientLight(0xffffff, 1.5));
  const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(3, 4, 6); scene.add(key);
  const rim = new THREE.DirectionalLight(0xf0bfd0, 1.2); rim.position.set(-5, -2, 3); scene.add(rim);

  // 로고 윤곽(그림 좌표 1024) → 가운데 기준 · 위아래 뒤집기
  const S = 1 / 190, LOGO_W = 538 * S;
  const toShape = (pts) => { const s = new THREE.Shape(); pts.forEach(([x, y], i) => (i ? s.lineTo((x - 512) * S, -(y - 512) * S) : s.moveTo((x - 512) * S, -(y - 512) * S))); return s; };
  const extrude = (pts) => { const g = new THREE.ExtrudeGeometry(toShape(pts), { depth: 0.5, bevelEnabled: true, bevelThickness: 0.07, bevelSize: 0.045, bevelSegments: 5, curveSegments: 4 }); g.translate(0, 0, -0.25); return g; };
  const matD = new THREE.MeshPhysicalMaterial({ color: "#7462c9", roughness: 0.34, clearcoat: 0.7, clearcoatRoughness: 0.25 });
  const matR = new THREE.MeshPhysicalMaterial({ color: "#e38a4c", roughness: 0.34, clearcoat: 0.7, clearcoatRoughness: 0.25 });
  const meshD = new THREE.Mesh(extrude(SHAPE.d), matD);
  const meshR = new THREE.Mesh(extrude(SHAPE.r), matR);
  const logo = new THREE.Group(); logo.add(meshD, meshR); scene.add(logo);
  logo.rotation.set(0.12, -0.38, 0.04);

  // 화면 기준 상태: x·y는 화면 가운데에서 -1~1, w는 화면 너비 대비 로고 너비, h는 높이 대비 최대
  const st = { x: 0, y: 0, w: 0.2, h: 1, apart: 0.55 };
  let halfH = 1, halfW = 1;
  const size = () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
    halfH = camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)); halfW = halfH * camera.aspect;
  };
  size();
  const heroSpot = () => {
    const r = $("#hero-fallback").getBoundingClientRect(), top = r.top + scrollY;
    return { x: (r.left + r.width / 2) / innerWidth * 2 - 1, y: -((top + r.height / 2) / innerHeight * 2 - 1), w: r.width / innerWidth * 0.95, h: 1 };
  };
  Object.assign(st, heroSpot());

  const render = () => {
    const w = Math.min(st.w * 2 * halfW, st.h * 2 * halfH);
    logo.scale.setScalar(w / LOGO_W);
    logo.position.set(st.x * halfW, st.y * halfH, 0);
    const a = st.apart * 0.42;   // 떨어진 정도 (로고 안 좌표)
    meshD.position.set(-a, a, 0); meshR.position.set(a, -a, 0);
    renderer.render(scene, camera);
  };
  gsap.ticker.add(render);

  /* --- 장면들 (첫 화면 → 넘어가기 → 왜 두레 → 카드 → 넘어가기 → 단계 → 마무리) --- */
  const M = mobile();
  const spots = {
    flip:   M ? { x: 0, y: -0.42, w: 0.62, h: 0.4 } : { x: 0, y: -0.3, w: 0.3, h: 0.46 },
    steps:  M ? { x: 0.5, y: 0.75, w: 0.24, h: 0.13 } : { x: () => slotSpot().x, y: () => slotSpot().y, w: () => slotSpot().w, h: 1 },   // 넓은 화면: 로고는 글 아래 빈 자리로 (언어를 바꾸면 다시 잼)
    numbers: M ? { x: 0, y: -0.58, w: 0.5, h: 0.3 } : { x: 0.46, y: -0.05, w: 0.3, h: 0.5 },
    final:  M ? { x: 0, y: -0.5, w: 0.62, h: 0.36 } : { x: -0.45, y: -0.05, w: 0.32, h: 0.55 },
  };
  const rgb = (hex) => { const c = new THREE.Color(hex); return { r: c.r, g: c.g, b: c.b }; };
  // 카드 안 로고 자리(.card__slot)의 화면 위치. 카드는 고정된 채 화면 위 2vh에 있다
  function slotSpot(card = $(".card--1")) {
    const slot = $(".card__slot", card);
    const cr = card.getBoundingClientRect(), sr = slot.getBoundingClientRect();
    const cy = (sr.top - cr.top) + innerHeight * 0.02 + sr.height / 2, cx = sr.left + sr.width / 2;
    const size = Math.min(sr.width * 0.5, sr.height * 0.75);
    return { x: cx / innerWidth * 2 - 1, y: -(cy / innerHeight * 2 - 1), w: size / innerWidth, h: 1 };
  }
  const spin = (n) => `+=${Math.PI * n}`;

  // 첫 화면: 고정된 채 네 바퀴 반
  gsap.timeline({ scrollTrigger: { trigger: "#hero", start: "top top", end: () => `+=${innerHeight * 1.2}`, pin: true, pinSpacing: false, scrub: true } })
    .to(logo.rotation, { y: spin(4), ease: "none" });

  // 넘어가기: 가운데로 와서 커지고, ㄷ과 ㄹ이 맞물린다
  gsap.timeline({ scrollTrigger: { trigger: "#transition", start: "top bottom", end: () => `+=${innerHeight / 4}`, scrub: true } })
    .to(st, { ...spots.flip, apart: 0 })
    .to(logo.rotation, { x: 0.28, z: 0.1 }, "<")
    .to("#glows", { autoAlpha: 1 }, "<")
    .to(".hero__lead, .hero__box .pill", { autoAlpha: 0 }, "<");   // 커진 모형이 글을 가리지 않게

  // 왜 두레: 고정, 제목과 그림자가 나타난다
  gsap.timeline({ scrollTrigger: { trigger: "#flip", end: () => `+=${innerHeight * 1.5}`, pin: true, pinSpacing: false, scrub: 1 } })
    .to(logo.rotation, { y: spin(2) })   // 한 바퀴: 반 바퀴면 뒷면(좌우 반전)이 보인다
    .to("#flip .anim", { opacity: 1, y: 0, duration: 0.5, stagger: 0.1 }, "<");

  // 카드: 한 장씩 올라오고, ㄹ의 색이 카드에 맞춰 바뀐다
  const cards = $$(".card:not(.card--1)");
  const dots = $$(".steps__dots i");
  const rColors = ["#d9658f", "#7a5fd6", "#f6c9a4", "#e38a4c", "#d9658f", "#f6c9a4"];   // 카드 2~7의 ㄹ 색
  const tl4 = gsap.timeline({ scrollTrigger: { trigger: "#steps", start: "top top", end: () => `+=${innerHeight * (cards.length + 1)}`, scrub: 1, pin: true, pinSpacing: false, invalidateOnRefresh: true } });
  tl4.to(st, { ...spots.steps, duration: 1 }, 0).to(logo.rotation, { x: 0.1, z: 0, duration: 1 }, 0).to(dots[0], { opacity: 1, duration: 1 }, 0);
  cards.forEach((card, i) => {
    const t = (i + 1) * 5;
    // 넓은 화면: 카드마다 글 길이가 달라 그 카드의 빈 자리로 옮긴다
    if (!M) tl4.to(st, { x: () => slotSpot(card).x, y: () => slotSpot(card).y, w: () => slotSpot(card).w, duration: 1, ease: "power2.inOut" }, t);
    tl4.to(card, { y: `-${(i + 1) * 96}vh`, duration: 1, ease: "power2.inOut" }, t)
      .to(matR.color, { ...rgb(rColors[i]), duration: 3 }, t - 1)
      .to(logo.rotation, { y: spin(2), duration: 4, ease: "power2.inOut" }, t - 1.5)
      .to(dots[i + 1], { opacity: 1, duration: 1 }, t)
      .to(dots[i], { opacity: 0.2, duration: 1 }, t);
  });
  tl4.to(dots, { opacity: 0.2, duration: 1 }, cards.length * 5 + 4);

  // 넘어가기 2: 색을 되돌리고 오른쪽으로
  gsap.timeline({ scrollTrigger: { trigger: "#second-transition", start: "top bottom", end: () => `+=${innerHeight * 2}`, scrub: true } })
    .to(matR.color, { ...rgb("#e38a4c"), duration: 1 }, 0)
    .to(st, { ...spots.numbers, duration: 1 }, 0);

  // 설치 세 단계: 번호가 차례로 밝아진다
  const nums = $$(".num");
  const tl6 = gsap.timeline({ scrollTrigger: { trigger: "#numbers", start: "top top", end: () => `+=${innerHeight * nums.length * 2}`, scrub: 0.2, pin: true, pinSpacing: true } });
  tl6.to("#numbers .big-heading", { opacity: 1, y: 0, duration: 1 }, 0);
  nums.forEach((n, i) => {
    tl6.to(nums.filter((x) => x !== n), { opacity: 0.3, duration: 0.5 }, i + 0.5)
      .to(n, { opacity: 1, duration: 1 }, i + 0.5)
      .to(logo.rotation, { y: spin(2), duration: 1, ease: "power2.inOut" }, i + 0.5);
  });

  // 마무리: 왼쪽으로 와서, 끌어서 돌려 볼 수 있다
  let grab = false;
  gsap.timeline({ scrollTrigger: {
      trigger: "#final", start: "top 85%", end: "top top", scrub: true,
      onEnter: () => { grab = true; box.classList.add("is-grab"); },
      onLeaveBack: () => { grab = false; box.classList.remove("is-grab"); },
    } })
    .to(st, { ...spots.final, duration: 1 }, 0)
    .to(logo.rotation, { x: 0.2, z: 0.05, duration: 1 }, 0)
    .to(".final__box", { opacity: 1, y: 0, duration: 0.6 }, 0.3);

  // 끌어서 돌리기 (손을 떼고 스크롤하면 제자리로)
  let drag = null, saved = null;
  box.addEventListener("pointerdown", (e) => { if (!grab) return; drag = { x: e.clientX, y: e.clientY }; saved = saved || logo.rotation.clone(); box.setPointerCapture(e.pointerId); });
  box.addEventListener("pointermove", (e) => {
    if (!drag) return;
    logo.rotation.y += (e.clientX - drag.x) * 0.006; logo.rotation.x += (e.clientY - drag.y) * 0.006;
    drag = { x: e.clientX, y: e.clientY };
  });
  const up = () => (drag = null);
  box.addEventListener("pointerup", up); box.addEventListener("pointercancel", up);
  addEventListener("scroll", () => { if (saved && !drag) { gsap.to(logo.rotation, { x: saved.x, y: saved.y, z: saved.z, duration: 1, ease: "power2.out" }); saved = null; } }, { passive: true });

  // 크기 바뀜: 휴대폰 ↔ 넓은 화면을 넘나들면 장면을 다시 짠다
  let wasMobile = M;
  addEventListener("resize", () => {
    size();
    if (mobile() !== wasMobile) location.reload();
    ScrollTrigger.refresh();
  });
}
