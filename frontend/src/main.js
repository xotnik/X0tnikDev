import * as THREE from 'three';
import './style.css';

const app=document.querySelector('#app');
const API_BASE=(import.meta.env.VITE_API_URL||'').trim().replace(/\/$/,'');
const apiUrl=(path)=>`${API_BASE}${path.startsWith('/')?path:`/${path}`}`;
let token=localStorage.getItem('gh_token')||'', me=null, servers=[], selected=null, currentPage='home', poll=null, pendingPlanId=null, pendingPromoCode='';
const $=s=>document.querySelector(s);
const money=n=>new Intl.NumberFormat('ru-RU').format(n)+' ₽';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const arr=v=>Array.isArray(v)?v:(Array.isArray(v?.items)?v.items:(Array.isArray(v?.plans)?v.plans:[]));
function toast(msg){const e=document.createElement('div');e.className='toast';e.textContent=msg;document.body.append(e);setTimeout(()=>e.remove(),3500)}
async function api(url,opts={}){const headers={...(opts.headers||{})};if(token)headers.Authorization='Bearer '+token;if(!(opts.body instanceof FormData)&&opts.body!==undefined)headers['Content-Type']='application/json';const r=await fetch(apiUrl(url),{...opts,headers});let d;try{d=await r.json()}catch{d={}}if(!r.ok){if(r.status===401&&token){logout(false)}throw Error(d.detail||d.error||`HTTP ${r.status}: запрос не выполнен`)}return d}
function btn(label,cls='ghost',attrs=''){return `<button class="btn ${cls}" ${attrs}>${label}</button>`}
function heading(k,title,desc,action=''){return `<div class="page-head"><div><div class="eyebrow">${k}</div><h1>${title}</h1><p>${desc}</p></div>${action}</div>`}
function stopPoll(){if(poll){clearInterval(poll);poll=null}}

function planFactsMarkup(p){
 const cpuPct=Math.round(Number(p.cpu||0)*100);
 const ports=p.extra_ports===0?'0 доп.':(p.extra_ports==null?'По тарифу':String(p.extra_ports));
 const backups=p.backups===0?'0':(p.backups==null?'По тарифу':String(p.backups));
 const databases=p.databases===0?'0':(p.databases==null?'По тарифу':String(p.databases));
 const ddos=p.ddos_label||'Условия узла';
 const items=[
  ['CPU',`${cpuPct}%`,'⚙'],
  ['RAM',`${p.ram} GB ${p.memory_type||'DDR4'}`,'▤'],
  ['Диск',`${p.disk} GB ${p.disk_type||'NVMe'}`,'▣'],
  ['Сеть',p.network||'По возможностям узла','◎'],
  ['Порты',ports,'↗'],
  ['Бэкапы',backups,'⟲'],
  ['Базы данных',databases,'▤'],
  ['DDoS-защита',ddos,'◈']
 ];
 return `<div class="tariff-feature-list">${items.map(([label,value,icon])=>`<div class="tariff-feature-row"><span class="tariff-feature-icon">${icon}</span><span class="tariff-feature-label">${label}</span><b>${esc(value)}</b></div>`).join('')}</div>${p.ddos_informational?'<p class="tariff-footnote">DDoS отмечена в описании тарифа. Фактическая фильтрация зависит от подключённого узла; в локальном режиме не активна.</p>':''}${p.id==='free'?'<p class="tariff-footnote">0 дополнительных портов — основной игровой порт сервера выдаётся автоматически.</p>':''}`;
}
function planPriceMarkup(p){
 return Number(p.price)===0?'<div class="price-value free-price">БЕСПЛАТНО</div>':`<div class="price-value">${money(p.price)}<small> / месяц</small></div>`;
}

async function landingView(){
 stopPoll();
 let plans=[];
 try{plans=arr(await api('/api/plans'))}catch{}
 const planCards=arr(plans).map((x,i)=>`<article class="price-card tariff-card ${x.id==='free'?'is-free':''} ${i===6?'is-featured':''}">
   ${x.id==='free'?'<span class="price-ribbon free-ribbon">FREE</span>':(i===6?'<span class="price-ribbon">Популярный</span>':'')}
   <div class="plan-topline"><span class="plan-mark">${String(i+1).padStart(2,'0')}</span><span>${x.ram} GB ${esc(x.memory_type||'DDR4')}</span></div>
   <h3>${esc(x.name)}</h3><p>${esc(x.description)}</p>
   ${planPriceMarkup(x)}
   ${planFactsMarkup(x)}
   <button class="btn ${x.id==='free'?'primary':(i===6?'primary':'ghost')} wide" data-public-plan="${esc(x.id)}">${x.id==='free'?'Получить бесплатно':'Выбрать тариф'} <span>↗</span></button>
 </article>`).join('');
 app.innerHTML=`<div class="public-site">
  <header class="public-nav">
   <a class="brand public-brand" href="#top" aria-label="GameHost — главная"><span class="brand-symbol"><img src="/gamehost-mark.svg" alt="GameHost"></span><span>gamehost<span class="brand-dot">.</span></span></a>
   <nav aria-label="Главная навигация"><a href="#features">Возможности</a><a href="#how">Как это работает</a><a href="#plans">Тарифы</a><a href="#promo">Промокод</a><a href="#faq">FAQ</a></nav>
   <div class="nav-actions"><button class="btn nav-login" id="publicLogin">${token?'Моя панель ↗':'Войти'}</button><button class="btn primary nav-cta" id="publicStart">${token?'Открыть панель':'Создать аккаунт'} <span>↗</span></button></div>
   <button class="mobile-menu" id="mobileMenu" aria-label="Открыть меню">☰</button>
  </header>

  <main id="top">
   <section class="public-hero">
    <div class="hero-copy">
     <div class="hero-kicker"><span class="live-pulse"></span> GAME SERVER PLATFORM <span class="kicker-sep">/</span> MINECRAFT JAVA</div>
     <h1>Играй на своём.<br><span>Управляй всем.</span></h1>
     <p class="hero-lead">Игровой сервер и понятная панель управления в одном месте. Запускай мир, настраивай файлы, выдавай доступ команде и автоматизируй рутину.</p>
     <div class="hero-actions"><button class="btn primary btn-large" id="heroChoose">Выбрать сервер <span>↗</span></button><button class="btn outline btn-large" id="heroPanel">${token?'Перейти в панель':'У меня уже есть аккаунт'}</button></div>
     <div class="hero-proof"><span><i>✓</i> Управление через браузер</span><span><i>✓</i> Контроль доступа</span><span><i>✓</i> Резервные копии</span></div>
    </div>
    <div class="hero-visual" aria-label="Иллюстрация панели управления сервером">
     <div class="visual-glow"></div><div class="visual-orbit orbit-one"></div><div class="visual-orbit orbit-two"></div>
     <div class="floating-chip chip-top"><span class="chip-dot"></span> PANEL PREVIEW</div>
     <div class="server-window">
      <div class="window-bar"><div class="window-dots"><i></i><i></i><i></i></div><span>GAMEHOST / CONSOLE</span><b>•••</b></div>
      <div class="window-body"><div class="window-sidebar"><b class="mini-logo"><img src="/gamehost-mark.svg" alt="GameHost"></b><i class="active">▦</i><i>▤</i><i>⌘</i><i>◈</i><i>⚙</i></div>
       <div class="window-main"><div class="window-heading"><div><small>MY SERVER / #01</small><b>Survival world</b></div><span class="server-online"><i></i> ONLINE</span></div>
        <div class="window-metrics"><div><small>CPU</small><b>12.8<span>%</span></b><div class="mini-bar"><i style="width:26%"></i></div></div><div><small>MEMORY</small><b>3.2<span> GB</span></b><div class="mini-bar"><i style="width:54%"></i></div></div><div><small>PLAYERS</small><b>08<span>/20</span></b><div class="mini-bar"><i style="width:40%"></i></div></div></div>
        <div class="window-console"><div><em>›</em> [Server thread/INFO]: Done! Server ready</div><div><em>›</em> Loaded 24 chunks in 0.42s</div><div><em>›</em> Player <strong>Alex</strong> joined the game</div><div class="console-cursor">› <i></i></div></div>
        <div class="window-footer"><span><i></i> Auto backup enabled</span><span>UPTIME&nbsp; 04:28:16</span></div>
       </div>
      </div>
     </div>
     <div class="floating-chip chip-bottom"><span class="sparkle">✦</span> YOUR WORLD. YOUR RULES.</div>
    </div>
    <div class="hero-bottomline"><span>01 — СТАРТУЙ БЫСТРО</span><span class="hero-scroll">SCROLL TO EXPLORE <b>↓</b></span><span>GAMEHOST PLATFORM</span></div>
   </section>

   <section class="trust-strip" aria-label="Ключевые возможности"><div><b>01</b><span>Консоль и команды</span></div><div><b>02</b><span>Файловый менеджер</span></div><div><b>03</b><span>Расписания задач</span></div><div><b>04</b><span>Бэкапы и доступы</span></div></section>

   <section id="features" class="public-section feature-section">
    <div class="section-heading"><div><div class="section-kicker">CONTROL WITHOUT LIMITS <span>— 01</span></div><h2>Всё важное.<br><span>В одной панели.</span></h2></div><p>Не нужно искать нужные настройки по разным сервисам. Основные инструменты управления сервером собраны в одном рабочем пространстве.</p></div>
    <div class="feature-showcase">
     <article class="feature-tile feature-console"><div class="tile-icon">⌘</div><div class="tile-meta">01 / LIVE CONTROL</div><h3>Консоль<br>в реальном времени</h3><p>Смотри логи, отправляй команды и контролируй состояние сервера из браузера.</p><div class="tile-terminal"><span>[Server] Starting...</span><span>[World] Loaded 24 chunks</span><span class="terminal-green">[Server] Done! For help type "help"</span><i>› <b></b></i></div></article>
     <article class="feature-tile feature-files"><div class="tile-icon">▤</div><div class="tile-meta">02 / FILE MANAGER</div><h3>Файлы<br>под рукой</h3><p>Загружай миры, редактируй конфиги, создавай папки и скачивай нужное.</p><div class="file-visual"><span>▸ <b>plugins</b></span><span>▸ <b>world</b></span><span>◇ server.properties <em>4.2 KB</em></span><span>◇ eula.txt <em>1 KB</em></span></div></article>
     <article class="feature-tile feature-schedule"><div class="tile-icon">◷</div><div class="tile-meta">03 / AUTOMATION</div><h3>Расписания<br>без рутины</h3><p>Запланируй запуск, остановку или перезапуск — разово, ежедневно или с интервалом.</p><div class="schedule-visual"><span>ПЕРЕЗАПУСК</span><b>04:00 <i>ЕЖЕДНЕВНО</i></b><small><i></i> Следующий запуск по расписанию</small></div></article>
     <article class="feature-tile feature-backup"><div class="tile-icon">◈</div><div class="tile-meta">04 / DATA SAFETY</div><h3>Резервные<br>копии</h3><p>Создавай ZIP-бэкапы инстанса и скачивай архивы для хранения.</p><div class="backup-visual"><div class="backup-ring">✓</div><div><b>backup_001.zip</b><small>Создана резервная копия</small></div></div></article>
     <article class="feature-tile feature-team"><div class="tile-icon">♙</div><div class="tile-meta">05 / TEAM ACCESS</div><h3>Команда<br>и роли</h3><p>Приглашай участников по email и выбирай уровень доступа к серверу.</p><div class="team-visual"><span>JD</span><span>MK</span><span>AL</span><b>+ роли доступа</b></div></article>
     <article class="feature-tile feature-startup"><div class="tile-icon">⚙</div><div class="tile-meta">06 / STARTUP</div><h3>Гибкий<br>Startup</h3><p>Выбирай обычный запуск или профиль Aikar. Память рассчитывается автоматически по тарифу.</p><div class="startup-visual"><span>STARTUP PROFILE</span><b>Normal <i>✓</i></b><span>OPTIMIZED MODE</span><b>Aikar G1GC <i>⚡</i></b></div></article>
    </div>
    <div class="feature-footnote"><span class="footnote-mark">*</span> Состав функций зависит от игрового узла. Автоустановка ядра доступна; каталоги плагинов, DNS и сетевые инструменты подключаются отдельно.</div>
   </section>

   <section class="panel-section">
    <div class="panel-copy"><div class="section-kicker">YOUR CONTROL CENTER <span>— 02</span></div><h2>Панель,<br>которая <span>понятна.</span></h2><p>От первого запуска до тонкой настройки — всё по полочкам. Серверы, биллинг, поддержка и инструменты администратора доступны из личного кабинета.</p><ul><li><span>✓</span> Обзор сервера и управление процессом</li><li><span>✓</span> Базы данных и резервные копии</li><li><span>✓</span> Сеть, порты и журнал активности</li><li><span>✓</span> Тикеты и история операций</li></ul><button class="btn primary" id="panelCta">Открыть панель <span>↗</span></button></div>
    <div class="panel-mock"><div class="mock-top"><b><i class="mock-brand-icon"><img src="/gamehost-mark.svg" alt=""></i> GAMEHOST</b><span>PANEL PREVIEW <em>●</em></span></div><div class="mock-content"><aside><b>▦</b><i>⌘</i><i>▤</i><i>◷</i><i>◈</i><i>♙</i><i>⚙</i></aside><div class="mock-main"><div class="mock-title"><div><small>SERVER OVERVIEW</small><h3>Мой Minecraft</h3></div><span class="mock-status">● ONLINE</span></div><div class="mock-cards"><div><small>CPU LOAD</small><b>18.4%</b><span class="mock-line"><i style="width:36%"></i></span></div><div><small>MEMORY</small><b>4.2 GB</b><span class="mock-line"><i style="width:68%"></i></span></div><div><small>STORAGE</small><b>12.8 GB</b><span class="mock-line"><i style="width:42%"></i></span></div></div><div class="mock-lower"><div><small>SERVER CONSOLE</small><p><i>›</i> Starting minecraft server...</p><p><i>›</i> Preparing spawn area: 100%</p><p class="mock-green"><i>›</i> Done! Server is ready</p><p><i>›</i> There are 8/20 players online</p></div><div class="mock-side-card"><small>QUICK ACTIONS</small><b>▶ Start</b><b>↻ Restart</b><b>■ Stop</b><hr><small>SERVER ADDRESS</small><strong>play.example.net</strong></div></div></div></div><div class="mock-bottom"><span>SECURE CONTROL</span><span>GAMEHOST / PANEL</span></div></div>
   </section>

   <section id="how" class="public-section how-section"><div class="section-heading"><div><div class="section-kicker">GET STARTED <span>— 03</span></div><h2>Три шага до<br><span>своего мира.</span></h2></div><p>Начни с аккаунта, выбери ресурсы и переходи к настройке игрового сервера.</p></div><div class="steps-grid"><article><span>01</span><div class="step-icon">♙</div><h3>Создай аккаунт</h3><p>Зарегистрируйся и открой личный кабинет GameHost.</p></article><article><span>02</span><div class="step-icon">▦</div><h3>Выбери тариф</h3><p>Подбери объём памяти и диска под свою сборку и игроков.</p></article><article><span>03</span><div class="step-icon">✦</div><h3>Настрой сервер</h3><p>Управляй запуском, файлами, расписаниями и участниками.</p></article></div></section>

   <section id="plans" class="public-section plans-section"><div class="section-heading"><div><div class="section-kicker">CHOOSE YOUR POWER <span>— 04</span></div><h2>Тариф под<br><span>твой масштаб.</span></h2></div><p>От небольшого сервера с друзьями до проекта с модами и активным онлайном. Выбери стартовую конфигурацию.</p></div><div class="pricing-grid">${planCards||'<div class="price-unavailable">Каталог тарифов временно недоступен. Проверьте подключение API.</div>'}</div><p class="pricing-note">* Цены и характеристики загружаются из каталога GameHost. Перед публичным приёмом заказов настройте реальные узлы и платёжную систему; текущий биллинг может работать в тестовом режиме.</p></section>

   <section class="roadmap-section"><div class="roadmap-heading"><div><div class="section-kicker">WHAT'S NEXT <span>— 05</span></div><h2>Развиваем платформу<br><span>вместе с вами.</span></h2></div><p>Развиваем дополнительные инструменты. Выбор ядра и автоматическая загрузка Minecraft JAR уже доступны при заказе.</p></div><div class="roadmap-grid"><article><span class="roadmap-icon">✧</span><div><b>Автоматическая установка ядра</b><p>После заказа автоматически устанавливаются Paper, Purpur, Vanilla или Fabric выбранной версии. Каталог модов и плагинов появится отдельно.</p></div><em>Доступно</em></article><article><span class="roadmap-icon">⌁</span><div><b>Поддомены и DNS</b><p>Привязка игрового адреса, управление записями и удобное подключение игроков.</p></div><em>В разработке</em></article><article><span class="roadmap-icon">⛨</span><div><b>Firewall и защита узлов</b><p>Управление сетевыми правилами и интеграция с защитой инфраструктуры.</p></div><em>Требует узла</em></article><article><span class="roadmap-icon">▧</span><div><b>MySQL / MariaDB</b><p>Отдельные сетевые базы данных для плагинов и приложений.</p></div><em>В разработке</em></article></div></section>

   <section id="faq" class="public-section faq-section"><div class="section-heading"><div><div class="section-kicker">NEED TO KNOW <span>— 06</span></div><h2>Частые<br><span>вопросы.</span></h2></div><p>Несколько ответов перед стартом. Подробности по своей услуге можно уточнить через поддержку в личном кабинете.</p></div><div class="faq-list"><details><summary>Какие игры поддерживаются сейчас?<i>+</i></summary><p>Текущая сборка ориентирована на Minecraft Java. Другие игры потребуют соответствующих серверных шаблонов и узлов.</p></details><details><summary>Какой тариф выбрать для Minecraft?<i>+</i></summary><p>Для ванильного сервера с небольшой компанией подойдёт стартовый тариф. Для модпаков, большого мира и активного онлайна обычно требуется больше оперативной памяти и процессорных ресурсов.</p></details><details><summary>Можно ли установить плагины и моды?<i>+</i></summary><p>Файлы можно загружать через файловый менеджер. Автоматическая установка ядра доступна при заказе. Каталоги плагинов и модпаков пока не подключены.</p></details><details><summary>Есть ли резервные копии?<i>+</i></summary><p>В панели можно создавать ZIP-копии файлов сервера и скачивать их. Для production-инфраструктуры рекомендуется настроить отдельное внешнее хранилище и расписание копирования.</p></details><details><summary>Можно ли подключиться к серверу из интернета?<i>+</i></summary><p>Для публичного подключения необходим работающий игровой узел с открытым портом, firewall и корректной сетевой маршрутизацией. Vercel размещает сайт, а не игровой процесс.</p></details><details><summary>Как происходит оплата?<i>+</i></summary><p>В текущей версии реализован тестовый баланс и учёт операций. Реальный платёжный шлюз нужно подключить отдельно до приёма оплаты от клиентов.</p></details></div></section>

   <section id="promo" class="promo-section">
    <div class="promo-copy"><div class="section-kicker">GAMEHOST REWARDS <span>— BONUS</span></div><h2>Есть промокод?<br><span>Забери награду.</span></h2><p>Активируй код от GameHost и получи бонус на баланс или игровой сервер. Каждый код можно использовать один раз на аккаунт.</p></div>
    <form class="promo-card" id="publicPromoForm"><label for="publicPromoCode">ВАШ ПРОМОКОД</label><div class="promo-input-row"><input id="publicPromoCode" name="code" autocomplete="off" maxlength="32" placeholder="Например, START-2026" required><button class="btn primary" type="submit">Активировать ↗</button></div><small>Для активации потребуется войти или создать аккаунт.</small></form>
   </section>

   <section class="final-cta"><div><div class="section-kicker">READY WHEN YOU ARE <span>— GAMEHOST</span></div><h2>Твой сервер.<br><span>Твой следующий уровень.</span></h2><p>Создай аккаунт и познакомься с панелью управления GameHost.</p></div><button class="btn primary btn-large" id="finalCta">${token?'Открыть панель':'Начать сейчас'} <span>↗</span></button><div class="cta-glow"></div></section>
  </main>

  <footer class="public-footer"><div class="footer-brand"><a class="brand" href="#top"><span class="brand-symbol"><img src="/gamehost-mark.svg" alt="GameHost"></span><span>gamehost<span class="brand-dot">.</span></span></a><p>Инструменты для управления игровыми серверами.</p></div><div class="footer-col"><b>Платформа</b><a href="#features">Возможности</a><a href="#plans">Тарифы</a><a href="#how">Как начать</a></div><div class="footer-col"><b>Помощь</b><a href="#faq">FAQ</a><a href="#" id="footerSupport">Поддержка</a><a href="#" id="footerPanel">Личный кабинет</a></div><div class="footer-bottom"><span>© ${new Date().getFullYear()} GameHost. Все права защищены.</span><span>Создано для игровых сообществ <b>✦</b></span><span class="footer-disclaimer">GameHost — самостоятельный проект, не связанный с Rustix.me или другими хостингами.</span></div></footer>
 </div>`;
 const backToPanel=()=>token?shell():authView('login');
 $('#publicLogin').onclick=backToPanel;$('#heroPanel').onclick=backToPanel;$('#publicStart').onclick=()=>token?shell():authView('register');
 const choose=()=>{if(token){shell().then(()=>navigate('order')).catch(e=>connectionError(e.message))}else authView('register')};
 $('#heroChoose').onclick=choose;$('#panelCta').onclick=backToPanel;$('#finalCta').onclick=()=>token?shell():authView('register');
 document.querySelectorAll('[data-public-plan]').forEach(b=>b.onclick=()=>{pendingPlanId=b.dataset.publicPlan;if(token){shell().then(()=>navigate('order')).catch(e=>connectionError(e.message))}else authView('register')});
 $('#footerPanel').onclick=e=>{e.preventDefault();backToPanel()};$('#footerSupport').onclick=e=>{e.preventDefault();token?shell().then(()=>navigate('support')):authView('register')};
 $('#publicPromoForm').onsubmit=async e=>{e.preventDefault();const code=new FormData(e.currentTarget).get('code').trim().toUpperCase();if(!code)return;if(!token){pendingPromoCode=code;authView('login');toast('Войди или зарегистрируйся — код сохранится.');return}try{const d=await api('/api/promos/redeem',{method:'POST',body:JSON.stringify({code})});me=await api('/api/me');toast(d.message);e.currentTarget.reset()}catch(err){toast(err.message)}};
 $('#mobileMenu').onclick=()=>$('.public-nav').classList.toggle('menu-open');
 document.querySelectorAll('.public-nav nav a').forEach(a=>a.onclick=()=>$('.public-nav').classList.remove('menu-open'));
}
function connectionError(message){stopPoll();app.innerHTML=`<div class="auth-wrap"><section class="auth-card"><div class="brand"><span class="logo"><img src="/gamehost-mark.svg" alt="GameHost"></span> gamehost<span style="color:#62dfc0">.</span></div><div class="eyebrow">CONNECTION PROBLEM</div><h1>Не удалось открыть панель</h1><p class="muted">${esc(message||'Backend сейчас недоступен.')}</p><p class="notice">Проверь, что запущено окно GameHost API (порт 8000). Токен входа сохранён, можно попробовать снова.</p><button class="btn primary wide" id="retryPanel">Повторить подключение</button><button class="btn ghost wide section-gap" id="goLogin">Войти другим аккаунтом</button><button class="tiny-btn section-gap" id="goPublic">На главную сайта</button></section></div>`;$('#retryPanel').onclick=init;$('#goLogin').onclick=()=>logout(false);$('#goPublic').onclick=landingView}

function authView(mode='login'){
 stopPoll();
 app.innerHTML=`<div class="auth-wrap"><div class="auth-card"><div class="brand"><span class="logo"><img src="/gamehost-mark.svg" alt="GameHost"></span> gamehost<span style="color:#62dfc0">.</span></div><div class="eyebrow">GAME SERVER HOSTING</div><h1>${mode==='login'?'С возвращением':'Создать аккаунт'}</h1><p class="muted">Личный кабинет игрового хостинга</p><form id="authForm">${mode==='register'?'<label>Имя пользователя<input name="username" required minlength="2" maxlength="32" placeholder="Ваш ник"></label>':''}<label>Email<input name="email" type="email" required placeholder="you@example.com"></label><label>Пароль<input name="password" type="password" required minlength="8" placeholder="Минимум 8 символов"></label><button class="btn primary wide" type="submit">${mode==='login'?'ВОЙТИ':'ЗАРЕГИСТРИРОВАТЬСЯ'}</button></form><p class="auth-switch"><a href="#" id="authHome">← Главная сайта</a></p><p class="auth-switch">${mode==='login'?'Нет аккаунта?':'Уже есть аккаунт?'} <a href="#" id="switchAuth">${mode==='login'?'Регистрация':'Войти'}</a></p></div></div>`;
 $('#switchAuth').onclick=e=>{e.preventDefault();authView(mode==='login'?'register':'login')};$('#authHome').onclick=e=>{e.preventDefault();landingView()};
 $('#authForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.currentTarget),body=Object.fromEntries(f.entries());try{const d=await api('/api/auth/'+(mode==='login'?'login':'register'),{method:'POST',body:JSON.stringify(body)});token=d.token;localStorage.setItem('gh_token',token);me=d.user;await shell();if(pendingPromoCode){const code=pendingPromoCode;pendingPromoCode='';try{const reward=await api('/api/promos/redeem',{method:'POST',body:JSON.stringify({code})});me=await api('/api/me');toast(reward.message)}catch(rewardError){toast(rewardError.message)}}if(pendingPlanId)await navigate('order')}catch(err){toast(err.message)}};
}
function logout(call=true){stopPoll();if(call)api('/api/auth/logout',{method:'POST'}).catch(()=>{});token='';me=null;localStorage.removeItem('gh_token');authView()}
async function shell(){
 me=await api('/api/me');servers=await api('/api/servers');
 app.innerHTML=`<div class="layout"><aside class="sidebar"><div class="brand"><span class="logo"><img src="/gamehost-mark.svg" alt="GameHost"></span><span>gamehost<span style="color:#62dfc0">.</span></span></div><div class="side-caption">ЛИЧНЫЙ КАБИНЕТ</div><nav id="nav">
 <button class="nav" data-page="public">⌂ <span>Главная сайта</span></button>
 <button class="nav active" data-page="home">◫ <span>Обзор аккаунта</span></button>
 <button class="nav" data-page="services">▣ <span>Мои серверы</span></button>
 <button class="nav" data-page="order">＋ <span>Заказать сервер</span></button>
 <button class="nav" data-page="billing">₽ <span>Биллинг</span></button>
 <button class="nav" data-page="loyalty">◇ <span>Ранги и бонусы</span></button>
 <button class="nav" data-page="support">✉ <span>Поддержка</span></button>
 ${me.is_admin?'<button class="nav" data-page="admin">⚙ <span>Админ-панель</span></button>':''}
 </nav><div class="sidebar-bottom"><div class="avatar"><img src="/gamehost-mark.svg" alt="GameHost"></div><div class="grow"><b>${esc(me.username)}</b><small>${esc(me.email)}</small></div><button class="tiny-btn" id="logout">Выйти</button></div></aside><main class="main"><header class="topbar"><div><div class="eyebrow">GAMEHOST CONTROL CENTER</div><div class="top-title" id="pageTitle">Главная</div></div><div class="local-pill"><span class="dot"></span> GAMEHOST PANEL</div></header><div id="content"></div></main></div>`;
 $('#logout').onclick=()=>logout();$('#nav').querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>navigate(b.dataset.page));await navigate(location.hash==='#billing'?'billing':'home');
}
function setPage(title,html){$('#pageTitle').textContent=title;$('#content').innerHTML=html}
async function navigate(p){stopPoll();currentPage=p;if(p==='public'){await landingView();return}$('#nav')?.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===p));try{
 if(p==='home')await home();if(p==='services')await services();if(p==='order')await orderPage();if(p==='billing')await billing();if(p==='loyalty')await loyalty();if(p==='support')await support();if(p==='admin')await admin();
 }catch(e){toast(e.message)}}
function metric(label,val,sub=''){return `<div class="metric"><small>${label}</small><strong>${val}</strong><span>${sub}</span></div>`}
async function home(){
 const d=await api('/api/dashboard');
 servers=arr(d?.servers).concat(arr(await api('/api/servers'))).filter((s,i,a)=>a.findIndex(x=>x.id===s.id)===i);
 const rank=me?.rank||{};
 const rankName=rank.name||'Новичок';
 const discount=Number(rank.discount_percent||0);
 const cashback=Number(rank.cashback_percent||0);
 const balanceVal=Number(me?.balance??d?.balance??0);
 setPage('Главная',`${heading('ОБЗОР','Добро пожаловать, '+esc(me?.username||me?.nick||'игрок'),'Управляйте игровыми серверами, услугами и балансом.','<button class="btn primary" id="goOrder">＋ Заказать сервер</button>')}<div class="metrics metrics-wide">${metric('БАЛАНС',money(balanceVal),'Доступно на аккаунте')}${metric('ВСЕ СЕРВЕРЫ',d?.servers_count??servers.length,'Арендованные услуги')}${metric('АКТИВНЫЕ',d?.active_count??0,'Запущенные серверы')}${metric('ВАШ РАНГ',esc(rankName),`Скидка ${discount}% · кэшбэк ${cashback}%`)}</div><div class="columns"><section class="card"><div class="card-top"><h2>Мои серверы</h2><button class="tiny-btn" id="allServers">Все услуги →</button></div>${arr(d?.servers).map(s=>{const st=String(s.status||'stopped');return `<div class="server-row"><div class="server-cube">▦</div><div class="grow"><b>${esc(s.name)}</b><small>${esc(s.plan_name)} · ${s.ram} GB RAM · ${esc(s.core||'paper')} · MC ${esc(s.minecraft_version||'1.21.4')} · ${esc(s.address||'')}</small></div><span class="state ${st==='running'?'on':''}">${esc(st.toUpperCase())}</span><button class="tiny-btn" data-server="${esc(s.id)}">Открыть</button></div>`}).join('')||'<div class="empty">У вас пока нет серверов. Закажите первый!</div>'}</section><section class="card"><h2>Инфраструктура</h2><div class="node-line"><span class="dot"></span><b>LOCAL-PC</b><span class="push green">ONLINE</span></div><p class="notice">Серверы работают на вашем компьютере. Публичные узлы и DDoS-защита пока не подключены.</p><div class="file-row">Подключение <span class="push">Локальное</span></div><div class="file-row">SFTP <span class="push">Не настроен</span></div></section></div><section class="card section-gap"><h2>Последние операции</h2>${arr(d?.transactions).map(t=>`<div class="file-row"><span>${esc(t.description)}</span><b class="push">${Number(t.amount)>0?'+':''}${money(Number(t.amount||0))}</b></div>`).join('')||'<p class="notice">Операций пока нет.</p>'}</section>`);
 $('#goOrder').onclick=()=>navigate('order');$('#allServers').onclick=()=>navigate('services');document.querySelectorAll('[data-server]').forEach(b=>b.onclick=()=>serverPanel(b.dataset.server));
}
async function services(){servers=arr(await api('/api/servers'));setPage('Мои серверы',`${heading('УСЛУГИ','Мои серверы','Ваши игровые инстансы и сроки аренды.','<button class="btn primary" id="buy">＋ Заказать сервер</button>')}<section class="card">${arr(servers).map(s=>`<div class="server-row"><div class="server-cube">▦</div><div class="grow"><b>${esc(s.name)}</b><small>${esc(s.plan_name)} · ${s.ram} GB RAM · ${s.disk} GB SSD · ${s.address}</small><small>Действует до ${new Date(s.expires_at).toLocaleString('ru-RU')}</small></div><span class="state ${s.status==='running'?'on':''}">${s.status.toUpperCase()}</span><button class="btn ghost" data-open="${s.id}">Панель</button></div>`).join('')||'<div class="empty">Список пуст. Создайте первый сервер.</div>'}</section>`);
 $('#buy').onclick=()=>navigate('order');document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>serverPanel(b.dataset.open));}
async function orderPage(){const plans=arr(await api('/api/plans'));setPage('Заказать сервер',`${heading('КАТАЛОГ УСЛУГ','Выберите тариф','Сравните ресурсы и ограничения каждого тарифа. Для Free стоимость заказа — 0 ₽.')}<div class="order-grid">${arr(plans).map((p,i)=>`<div class="card plan-card tariff-card ${p.id==='free'?'is-free':''}"><div class="eyebrow">${p.id==='free'?'БЕСПЛАТНЫЙ ТАРИФ':`${p.ram} GB RAM`}</div><h2>${esc(p.name)}</h2><p>${esc(p.description)}</p>${planPriceMarkup(p)}${planFactsMarkup(p)}<button class="btn primary wide" data-plan="${esc(p.id)}">${p.id==='free'?'ПОЛУЧИТЬ FREE':'ВЫБРАТЬ ТАРИФ'}</button></div>`).join('')}</div>`);
 document.querySelectorAll('[data-plan]').forEach(b=>b.onclick=()=>orderForm(plans.find(p=>p.id===b.dataset.plan)));
 if(pendingPlanId){const plan=plans.find(p=>p.id===pendingPlanId);pendingPlanId=null;if(plan)orderForm(plan)}
}
async function orderForm(plan){
 const c=$('#content');
 let catalog={cores:[{id:'paper',name:'Paper'},{id:'purpur',name:'Purpur'},{id:'vanilla',name:'Vanilla'},{id:'fabric',name:'Fabric'}],versions:['26.4','26.3','26.2','26.1','1.21.11','1.21.10','1.21.9','1.21.8','1.21.7','1.21.6','1.21.5','1.21.4','1.21.1','1.20.6','1.20.4','1.20.1']};
 try{catalog=await api('/api/software/catalog')}catch{}
 const coreOptions=arr(catalog?.cores).map(x=>`<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
 const versionOptions=arr(catalog?.versions).map(v=>`<option value="${esc(v)}" ${v==='26.4'?'selected':''}>${esc(v)}</option>`).join('');
 c.insertAdjacentHTML('beforeend',`<div class="modal-back" id="modal"><form class="modal card order-modal" id="orderForm"><button type="button" class="modal-x" id="close">×</button><div class="eyebrow">НОВЫЙ ЗАКАЗ · MINECRAFT JAVA</div><h2>${esc(plan.name)} · ${Number(plan.price)===0?'БЕСПЛАТНО':money(plan.price)+'/мес.'}</h2>${planFactsMarkup(plan)}<label>Название сервера<input name="name" required minlength="2" maxlength="32" value="Мой Minecraft"></label><div class="order-software-grid"><label>Ядро сервера<select name="core">${coreOptions}</select><small>Paper и Purpur — плагины; Fabric — моды; Vanilla — официальное ядро.</small></label><label>Версия Minecraft<select name="minecraft_version">${versionOptions}</select></label></div><label>Период аренды<select name="period"><option value="day">1 день</option><option value="week">1 неделя</option><option value="month" selected>1 месяц</option></select></label><label>Промокод на скидку<input name="promo_code" placeholder="WELCOME10"></label><div class="notice" id="quoteInfo">Стоимость рассчитается перед заказом.</div><div class="install-info">✦ После оплаты GameHost скачает выбранное ядро. Для Minecraft 26.x на игровом узле нужна Java 25+. Первый запуск потребует принятия EULA.</div><label class="check"><input type="checkbox" required> Согласен с условиями услуги</label><button class="btn primary wide" type="submit">ПОДТВЕРДИТЬ ЗАКАЗ</button></form></div>`);
 $('#close').onclick=()=>$('#modal').remove();
 const form=$('#orderForm');
 async function quote(){const f=new FormData(form);try{const q=await api('/api/orders/quote',{method:'POST',body:JSON.stringify({plan_id:plan.id,period:f.get('period'),name:f.get('name')||'server',promo_code:f.get('promo_code')||null})});$('#quoteInfo').textContent=`К оплате: ${money(q.total)} · скидка по рангу: ${money(q.rank_discount)} · промокод: ${money(q.promo_discount)} · кэшбэк: ${money(q.cashback)}`}catch(e){$('#quoteInfo').textContent=e.message}}
 form.period.onchange=quote;form.promo_code.onchange=quote;form.name.onchange=quote;await quote();
 form.onsubmit=async e=>{e.preventDefault();const f=new FormData(form);try{const d=await api('/api/orders',{method:'POST',body:JSON.stringify({plan_id:plan.id,period:f.get('period'),name:f.get('name'),promo_code:f.get('promo_code')||null,core:f.get('core'),minecraft_version:f.get('minecraft_version'),location:'local'})});toast(d.message);$('#modal').remove();me=await api('/api/me');await serverPanel(d.server.id,'console')}catch(err){toast(err.message)}};
}
async function serverPanel(id,tab='console'){selected=id;const s=arr(await api('/api/servers')).find(x=>x.id===id);if(!s)throw Error('Сервер не найден');const tabs=['console','files','sftp','databases','schedules','users','backups','network','software','startup','settings','activity'];setPage('Панель сервера',`${heading('УПРАВЛЕНИЕ СЕРВЕРОМ',esc(s.name),`${esc(s.plan_name)} · ${s.ram} GB RAM · ${esc(s.core||'paper')} · MC ${esc(s.minecraft_version||'1.21.4')} · ${s.address}`,'<button class="btn ghost" id="backServices">← К серверам</button>')}<div class="tabbar">${tabs.map(t=>`<button class="tab ${tab===t?'active':''}" data-tab="${t}">${({manage:'Обзор',files:'Файлы',sftp:'SFTP',databases:'Базы данных',schedules:'Расписания',users:'Пользователи',backups:'Бэкапы',network:'Сеть',console:'Консоль',software:'ПО и плагины',startup:'Startup',settings:'Настройки',activity:'Активность'})[t]}</button>`).join('')}</div><div id="serverContent"></div>`);
 $('#backServices').onclick=()=>navigate('services');document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>serverPanel(id,b.dataset.tab));const area=$('#serverContent');
 if(s.access_role!=='owner'&&['databases','schedules','users','network','startup','settings'].includes(tab)){area.innerHTML='<section class="card"><h2>Недостаточно прав</h2><p class="notice">Этот раздел доступен только владельцу сервера.</p></section>';return}
 if(tab==='manage'){area.innerHTML=`<section class="card"><div class="card-top"><h2>Состояние инстанса</h2><span class="state ${s.status==='running'?'on':''}">${s.status.toUpperCase()}</span></div><div class="metrics metrics-wide">${metric('ПАМЯТЬ',s.ram+' GB','Тариф')}${metric('CPU',s.cpu+' vCPU','Выделено')}${metric('ДИСК',s.disk+' GB','SSD')}${metric('ПОРТ',s.port,'Minecraft')}</div><div class="actions"><button class="btn primary" id="startServer" ${s.status==='running'||s.access_role==='viewer'||s.install_status!=='ready'?'disabled':''}>▶ Запустить</button><button class="btn danger" id="stopServer" ${s.status!=='running'||s.access_role==='viewer'?'disabled':''}>■ Остановить</button><button class="btn ghost" id="restartServer" ${s.access_role==='viewer'||s.install_status!=='ready'?'disabled':''}>↻ Перезапустить</button>${s.access_role==='owner'?'<button class="btn ghost" id="renewServer">Продлить</button>':''}</div><p class="notice">Выбранное ядро скачивается автоматически после заказа. Перед первым запуском подтвердите EULA Minecraft.</p></section><section class="card section-gap"><h2>Подключение</h2><div class="node-line"><b>${s.address}</b><button class="tiny-btn push" id="copyAddress">Копировать</button></div><p class="notice">Адрес доступен локально на этом ПК. Публичный IP и DNS не настроены.</p></section>`;
 $('#startServer').onclick=async()=>{try{await api(`/api/servers/${id}/start`,{method:'POST',body:JSON.stringify({accept_eula:confirm('Вы прочитали и принимаете Minecraft EULA?')})});toast('Сервер запускается');serverPanel(id)}catch(e){toast(e.message)}};
 $('#stopServer').onclick=async()=>{try{await api(`/api/servers/${id}/stop`,{method:'POST'});toast('Сервер остановлен');serverPanel(id)}catch(e){toast(e.message)}};$('#restartServer').onclick=async()=>{if(!confirm('Перезапустить Minecraft-сервер?'))return;try{await api(`/api/servers/${id}/restart`,{method:'POST'});toast('Сервер перезапускается');serverPanel(id)}catch(e){toast(e.message)}};
 $('#copyAddress').onclick=()=>navigator.clipboard?.writeText(s.address).then(()=>toast('Адрес скопирован'));
 if($('#renewServer'))$('#renewServer').onclick=async()=>{const period=prompt('Период продления: day, week или month','month');if(!period)return;try{const d=await api(`/api/servers/${id}/renew`,{method:'POST',body:JSON.stringify({period})});toast('Продлено. Списано '+money(d.charged));me=await api('/api/me');serverPanel(id)}catch(e){toast(e.message)}};
 }
 if(tab==='files')await filePanel(id,'');
 if(tab==='sftp')sftpPanel(id,s);
 if(tab==='databases')await databasesPanel(id);
 if(tab==='schedules')await schedulesPanel(id);
 if(tab==='users')await usersPanel(id);
 if(tab==='network')await networkPanel(id);
 if(tab==='startup'){
  try{await startupPanel(id)}
  catch(error){
   area.innerHTML=`<section class="card startup-error-card"><div class="eyebrow">STARTUP</div><h2>Не удалось загрузить настройки запуска</h2><p class="notice">${esc(error.message||'Неизвестная ошибка')}</p><button class="btn primary" id="retryStartup">Повторить</button></section>`;
   $('#retryStartup').onclick=()=>serverPanel(id,'startup');
  }
 }
 if(tab==='activity')await activityPanel(id);
 if(tab==='console')await consolePanel(id);
 if(tab==='software')softwarePanel(id);
 if(tab==='backups')await backupPanel(id);
 if(tab==='settings')await settingsPanel(id,s);
}

function sftpPanel(id, server){
 $('#serverContent').innerHTML=`
  <section class="card">
   <div class="eyebrow">SECURE FILE TRANSFER</div>
   <h2>Подключение по SFTP</h2>
   <p class="notice">SFTP ещё не настроен на игровом узле.</p>
   <div class="file-row"><b>Статус</b><span class="push muted">Не подключено</span></div>
   <div class="file-row"><b>Сервер</b><span class="push muted">Ожидает настройки SSH/SFTP</span></div>
   <p class="notice">После настройки узла здесь появятся фактические адрес, порт и имя пользователя. Вымышленные параметры подключения не отображаются.</p>
  </section>`;
}

function fileVisualIcon(name,isDir){
 if(isDir)return '<svg class="file-visual folder" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
 const ext=(name.split('.').pop()||'').toLowerCase();
 if(['zip','rar','7z','gz','tgz','tar','bz2','xz'].includes(ext)||name.toLowerCase().endsWith('.tar.gz'))return '<svg class="file-visual archive" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5M11 9v2m0 2v2m0 2v2"/></svg>';
 return '<svg class="file-visual document" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5M9 12h6M9 16h6"/></svg>';
}
async function filePanel(id,path){
 const d=await api(`/api/servers/${id}/files?path=${encodeURIComponent(path)}`);
 const access=(await api('/api/servers')).find(x=>x.id===id)?.access_role;
 const viewOnly=access==='viewer';
 const area=$('#serverContent');
 area.innerHTML=`<section class="card file-manager-card">
  <div class="file-toolbar file-toolbar-new">
   <div><div class="file-path-label">ПУТЬ К ФАЙЛАМ</div><strong>${path?esc(path):'Корень сервера'}</strong></div>
   <div class="actions file-toolbar-actions"><button class="btn ghost" id="openTrash">♲ Корзина</button>${viewOnly?'':'<button class="btn ghost" id="folder">＋ Папка</button><label class="btn primary">↑ Загрузить<input type="file" id="upload" hidden></label>'}</div>
  </div>
  <div class="file-search-wrap"><span>⌕</span><input id="fileSearch" type="search" placeholder="Поиск файлов и папок по названию…"><small id="fileSearchCount">${d.items.length} элементов</small></div>
  <div class="file-table file-table-modern">
   <div class="file-table-head"><span>ИМЯ</span><span>ТИП</span><span>РАЗМЕР</span><span></span></div>
   <div id="fileRows">${arr(d?.items).map(f=>`<div class="file-entry file-entry-modern" data-file-row data-name="${esc(f.name.toLowerCase())}" data-path="${esc(f.name)}">
    <span class="file-name-cell"><button class="file-menu-trigger" data-menu="${esc(f.name)}" aria-label="Действия с ${esc(f.name)}" ${viewOnly?'disabled':''}>⋯</button>${fileVisualIcon(f.name,f.directory)}<button class="file-link" data-open="${esc(f.name)}" data-dir="${f.directory}">${esc(f.name)}</button></span>
    <span class="file-kind">${f.directory?'Папка':(f.name.toLowerCase().endsWith('.tar.gz')?'Архив':(f.name.split('.').pop()||'Файл').toUpperCase())}</span>
    <span class="file-size">${f.size===null?'—':bytes(f.size)}</span>
    <span class="file-row-extra">${f.directory?'':`<button class="tiny-btn" data-edit="${esc(f.name)}">Открыть</button>`}<button class="tiny-btn" data-download="${esc(f.name)}" ${f.directory?'disabled':''}>Скачать</button></span>
   </div>`).join('')||'<div class="empty">В этой папке пока пусто</div>'}</div>
  </div>
 </section>`;
 const refresh=()=>filePanel(id,path);
 const fullPath=name=>[path,name].filter(Boolean).join('/');
 document.querySelectorAll('[data-open]').forEach(b=>{if(b.dataset.dir==='true')b.onclick=()=>filePanel(id,fullPath(b.dataset.open))});
 document.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>fileEditorPanel(id,fullPath(b.dataset.edit),path));
 if($('#fileSearch'))$('#fileSearch').oninput=()=>{const q=$('#fileSearch').value.trim().toLocaleLowerCase();let count=0;document.querySelectorAll('[data-file-row]').forEach(row=>{const show=row.dataset.name.includes(q);row.hidden=!show;if(show)count++});$('#fileSearchCount').textContent=`${count} из ${d.items.length} элементов`};
 if($('#openTrash'))$('#openTrash').onclick=()=>fileTrashPanel(id,path);
 if($('#folder'))$('#folder').onclick=async()=>{const name=prompt('Название папки');if(name)try{await api(`/api/servers/${id}/files/mkdir`,{method:'POST',body:JSON.stringify({path:fullPath(name)})});refresh()}catch(e){toast(e.message)}};
 if($('#upload'))$('#upload').onchange=async e=>{const file=e.target.files[0];if(!file)return;const fd=new FormData();fd.append('file',file);try{await api(`/api/servers/${id}/files/upload?path=${encodeURIComponent(path)}`,{method:'POST',body:fd});toast('Файл загружен');refresh()}catch(e){toast(e.message)}};
 async function doAction(action,name){
  const filePath=fullPath(name);
  try{
   if(action==='trash'){await api(`/api/servers/${id}/files/trash`,{method:'POST',body:JSON.stringify({path:filePath})});toast('Перемещено в корзину. Хранение — 7 дней.');}
   if(action==='delete'){if(!confirm(`Удалить "${name}" навсегда? Это действие нельзя отменить.`))return;await api(`/api/servers/${id}/files?path=${encodeURIComponent(filePath)}`,{method:'DELETE'});toast('Удалено безвозвратно');}
   if(action==='rename'){const newName=prompt('Новое имя:',name);if(!newName||newName===name)return;await api(`/api/servers/${id}/files/rename`,{method:'POST',body:JSON.stringify({path:filePath,new_name:newName})});toast('Переименовано');}
   if(action==='move'){const destination=prompt('Путь папки назначения (пусто — корень сервера):',path);if(destination===null)return;await api(`/api/servers/${id}/files/move`,{method:'POST',body:JSON.stringify({path:filePath,destination:destination.trim().replace(/^\/+|\/+$/g,'')})});toast('Перемещено');}
   if(action==='archive'){const result=await api(`/api/servers/${id}/files/archive`,{method:'POST',body:JSON.stringify({path:filePath})});toast(`Создан архив ${result.filename}`);}
   refresh();
  }catch(e){toast(e.message)}
 }
 function showMenu(button,name,x,y){
  document.querySelectorAll('.file-context-menu').forEach(m=>m.remove());
  const menu=document.createElement('div');menu.className='file-context-menu';
  menu.innerHTML=`<button data-action="rename">Переименовать</button><button data-action="move">Переместить</button><button data-action="archive">Архивировать в tar.gz</button><div></div><button data-action="trash">Удалить в корзину</button><button class="danger" data-action="delete">Удалить навсегда</button>`;
  document.body.append(menu);
  const rect=button?.getBoundingClientRect();
  menu.style.left=Math.max(8,Math.min(x??rect?.left??8,window.innerWidth-205))+'px';
  menu.style.top=Math.max(8,Math.min(y??rect?.bottom??8,window.innerHeight-260))+'px';
  menu.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>{const action=b.dataset.action;menu.remove();doAction(action,name)});
  setTimeout(()=>document.addEventListener('click',()=>menu.remove(),{once:true}),0);
 }
 document.querySelectorAll('[data-menu]').forEach(b=>b.onclick=e=>{e.stopPropagation();const r=b.getBoundingClientRect();showMenu(b,b.dataset.menu,r.left,r.bottom)});
 document.querySelectorAll('[data-file-row]').forEach(row=>row.addEventListener('contextmenu',e=>{if(viewOnly)return;e.preventDefault();showMenu(null,row.dataset.path,e.clientX,e.clientY)}));
 document.querySelectorAll('[data-download]').forEach(b=>b.onclick=async()=>{try{const url=`/api/servers/${id}/files/download?path=${encodeURIComponent(fullPath(b.dataset.download))}`;const resp=await fetch(apiUrl(url),{headers:{Authorization:'Bearer '+token}});if(!resp.ok)throw Error('Не удалось скачать');const blob=await resp.blob(),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=b.dataset.download;a.click();URL.revokeObjectURL(a.href)}catch(e){toast(e.message)}});
}
async function fileTrashPanel(id,returnPath){
 const d=await api(`/api/servers/${id}/files/trash`);
 const area=$('#serverContent');
 area.innerHTML=`<section class="card file-manager-card"><div class="file-toolbar file-toolbar-new"><div><div class="file-path-label">FILE MANAGER / TRASH</div><h2>Корзина</h2><p class="notice">Удалённые файлы хранятся 7 дней, затем удаляются автоматически.</p></div><button class="btn ghost" id="backFileList">← К файлам</button></div>
 <div class="file-table file-table-modern"><div class="file-table-head"><span>ИМЯ</span><span>ИСХОДНАЯ ПАПКА</span><span>УДАЛЁН</span><span>ДЕЙСТВИЯ</span></div>
 ${arr(d?.items).map(f=>`<div class="file-entry file-entry-modern"><span class="file-name-cell">${fileVisualIcon(f.name,f.is_directory)}<b>${esc(f.name)}</b></span><span class="file-kind">${esc(f.original_path)}</span><span class="file-size">${new Date(f.deleted_at).toLocaleDateString('ru-RU')} · до ${new Date(f.expires_at).toLocaleDateString('ru-RU')}</span><span class="file-row-extra"><button class="tiny-btn" data-restore="${f.id}">Восстановить</button><button class="tiny-btn red" data-trash-delete="${f.id}">Удалить</button></span></div>`).join('')||'<div class="empty">Корзина пуста</div>'}
 </div></section>`;
 $('#backFileList').onclick=()=>filePanel(id,returnPath);
 document.querySelectorAll('[data-restore]').forEach(b=>b.onclick=async()=>{try{await api(`/api/servers/${id}/files/trash/${b.dataset.restore}/restore`,{method:'POST'});toast('Файл восстановлен');fileTrashPanel(id,returnPath)}catch(e){toast(e.message)}});
 document.querySelectorAll('[data-trash-delete]').forEach(b=>b.onclick=async()=>{if(!confirm('Удалить из корзины безвозвратно?'))return;try{await api(`/api/servers/${id}/files/trash/${b.dataset.trashDelete}`,{method:'DELETE'});fileTrashPanel(id,returnPath)}catch(e){toast(e.message)}});
}
async function fileEditorPanel(id,filePath,returnPath){const d=await api(`/api/servers/${id}/files/read?path=${encodeURIComponent(filePath)}`);$('#serverContent').innerHTML=`<section class="card"><div class="card-top"><h2>Редактор файла</h2><span class="eyebrow">${esc(filePath)}</span></div><textarea class="editor" id="fileEditor" spellcheck="false">${esc(d.content)}</textarea><div class="actions section-gap"><button class="btn primary" id="saveFile">Сохранить</button><button class="btn ghost" id="cancelEdit">Назад к файлам</button></div></section>`;$('#cancelEdit').onclick=()=>filePanel(id,returnPath);$('#saveFile').onclick=async()=>{try{await api(`/api/servers/${id}/files/write`,{method:'PUT',body:JSON.stringify({path:filePath,content:$('#fileEditor').value})});toast('Файл сохранён');filePanel(id,returnPath)}catch(e){toast(e.message)}}}

function bytes(n){return n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB'}
async function consolePanel(id){
 const server=(await api('/api/servers')).find(x=>x.id===id);
 const access=server?.access_role;
 const viewOnly=access==='viewer';
 const area=$('#serverContent');
 const installText=server?.install_status==='ready'?'Ядро установлено':server?.install_status==='installing'?'Скачиваем и устанавливаем ядро…':server?.install_status==='error'?'Ошибка установки ядра':'Ожидает установки';
 const metricCard=(id,label,value,sub,percent)=>`<div class="resource-card"><div class="resource-label">${label}</div><b id="${id}-value">${value}</b><div class="resource-track"><i id="${id}-bar" style="width:${Math.max(0,Math.min(100,percent||0))}%"></i></div><small id="${id}-sub">${sub}</small></div>`;
 area.innerHTML=`<section class="card console-card"><div class="console-topline"><div><div class="eyebrow">${esc((server?.core||'paper').toUpperCase())} · MINECRAFT ${esc(server?.minecraft_version||'1.21.4')}</div><h2>Консоль Minecraft</h2><p class="notice">Командная строка и поток логов сервера. Команды доступны только при запущенном процессе.</p></div><div class="console-controls"><span class="state ${server?.install_status==='ready'?'on':''}" id="installStatus">${esc(installText)}</span><span class="state ${server?.status==='running'?'on':''}" id="processStatus">${server?.status==='running'?'ONLINE':'OFFLINE'}</span>${server?.install_status==='error'&&!viewOnly?'<button class="tiny-btn" id="retryInstall">Повторить установку</button>':''}</div></div>
 <div class="resource-grid" id="resourceGrid">
 ${metricCard('resource-cpu','CPU', '—', `Лимит тари
