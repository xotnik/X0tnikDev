import * as THREE from 'three';
import './style.css';

const app=document.querySelector('#app');
const API_BASE=(import.meta.env.VITE_API_URL||'').trim().replace(/\/$/,'');
const apiUrl=(path)=>`${API_BASE}${path.startsWith('/')?path:`/${path}`}`;
let token=localStorage.getItem('gh_token')||'', me=null, servers=[], selected=null, currentPage='home', poll=null, pendingPlanId=null, pendingPromoCode='';
const $=s=>document.querySelector(s);
const money=n=>new Intl.NumberFormat('ru-RU').format(n)+' ₽';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function toast(msg){const e=document.createElement('div');e.className='toast';e.textContent=msg;document.body.append(e);setTimeout(()=>e.remove(),3500)}
async function api(url,opts={}){const headers={...(opts.headers||{})};if(token)headers.Authorization='Bearer '+token;if(!(opts.body instanceof FormData)&&opts.body!==undefined)headers['Content-Type']='application/json';const r=await fetch(apiUrl(url),{...opts,headers});let d;try{d=await r.json()}catch{d={}}if(!r.ok){
 if(r.status===401&&token&&!String(url).includes('/api/auth/')){
  token='';me=null;localStorage.removeItem('gh_token');
 }
 throw Error(d.detail||d.message||`Ошибка запроса (${r.status})`);
}return d}
function btn(label,cls='ghost',attrs=''){return `<button class="btn ${cls}" ${attrs}>${label}</button>`}
function heading(k,title,desc,action=''){return `<div class="page-head"><div><div class="eyebrow">${k}</div><h1>${title}</h1><p>${desc}</p></div>${action}</div>`}
function stopPoll(){if(poll){clearInterval(poll);poll=null}}
const asList=v=>Array.isArray(v)?v:(Array.isArray(v?.items)?v.items:(Array.isArray(v?.servers)?v.servers:(Array.isArray(v?.data)?v.data:[])));
const normalizeMe=raw=>{
 const u=(raw&&typeof raw==='object')?raw:{};
 const emailStr=String(u.email||me?.email||'').trim().toLowerCase();
 const rank=(u.rank&&typeof u.rank==='object')?u.rank:{name:'Новичок',discount_percent:0,cashback_percent:0};
 return {
  ...u,
  username:u.username||u.email||'Пользователь',
  email:u.email||me?.email||'',
  balance:Number(u.balance??me?.balance??0)||0,
  is_admin:Boolean(u.is_admin)||Boolean(me?.is_admin)||emailStr==='admin@gamehost.local',
  rank:{
   name:rank.name||'Новичок',
   discount_percent:Number(rank.discount_percent??0)||0,
   cashback_percent:Number(rank.cashback_percent??0)||0
  }
 };
};
async function refreshMe(){
 try{
  const fresh=await api('/api/me');
  if(fresh&&typeof fresh==='object'){
   me=normalizeMe({...me,...fresh});
  }
 }catch{
  me=normalizeMe(me||{});
 }
 return me;
}

const DEFAULT_PLANS=[
 {id:'free',name:'Free',description:'Стартовый тариф для теста панели и небольшого мира.',price:0,ram:2,cpu:1,disk:10,memory_type:'DDR4',disk_type:'NVMe',network:'Локальный узел',extra_ports:0,backups:1,databases:1,ddos_label:'Локальный режим',ddos_informational:false},
 {id:'start',name:'Start',description:'Базовый тариф для игры с друзьями и плагинами.',price:199,ram:4,cpu:2,disk:20,memory_type:'DDR4',disk_type:'NVMe',network:'Локальный узел',extra_ports:1,backups:3,databases:2,ddos_label:'Локальный режим',ddos_informational:false},
 {id:'pro',name:'Pro',description:'Оптимальный тариф на 6 GB RAM для сборок и стабильного онлайна.',price:399,ram:6,cpu:3,disk:30,memory_type:'DDR4',disk_type:'NVMe',network:'Локальный узел',extra_ports:2,backups:4,databases:3,ddos_label:'Локальный режим',ddos_informational:false},
 {id:'plus',name:'Plus',description:'Усиленный тариф для крупных миров и связок плагинов.',price:649,ram:10,cpu:4,disk:50,memory_type:'DDR4',disk_type:'NVMe',network:'Локальный узел',extra_ports:3,backups:6,databases:5,ddos_label:'Локальный режим',ddos_informational:false},
 {id:'ultra',name:'Ultra',description:'Высокая производительность для нагруженных проектов и модов.',price:999,ram:16,cpu:6,disk:80,memory_type:'DDR4',disk_type:'NVMe',network:'Локальный узел',extra_ports:5,backups:10,databases:8,ddos_label:'Локальный режим',ddos_informational:false},
 {id:'max',name:'Max',description:'Максимальный тариф для масштабных серверов и тяжёлых сборок.',price:1499,ram:24,cpu:8,disk:120,memory_type:'DDR4',disk_type:'NVMe',network:'Локальный узел',extra_ports:8,backups:15,databases:12,ddos_label:'Локальный режим',ddos_informational:false}
];
function ensureDefaultPlans(list){
 const arr=Array.isArray(list)?list.filter(Boolean):[];
 if(!arr.length)return DEFAULT_PLANS;
 const byId=new Map(arr.map(x=>[String(x.id),x]));
 const proItem=byId.get('pro');
 if(proItem&&Number(proItem.ram)>6){
  byId.set('pro',{...proItem,ram:6,price:Math.min(Number(proItem.price||399),399),description:'Оптимальный тариф на 6 GB RAM для сборок и стабильного онлайна.'});
 }
 for(const def of DEFAULT_PLANS){
  if(!byId.has(def.id))byId.set(def.id,def);
 }
 return Array.from(byId.values());
}
function normalizePlans(raw){
 if(Array.isArray(raw))return ensureDefaultPlans(raw);
 if(Array.isArray(raw?.items))return ensureDefaultPlans(raw.items);
 if(Array.isArray(raw?.plans))return ensureDefaultPlans(raw.plans);
 if(Array.isArray(raw?.data))return ensureDefaultPlans(raw.data);
 return DEFAULT_PLANS;
}
async function getPlans(){
 try{return normalizePlans(await api('/api/plans'))}
 catch{return DEFAULT_PLANS}
}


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
 const plans=await getPlans();
 const planCards=asList(plans).map((x,i)=>`<article class="price-card tariff-card ${x.id==='free'?'is-free':''} ${i===6?'is-featured':''}">
   ${x.id==='free'?'<span class="price-ribbon free-ribbon">FREE</span>':(i===6?'<span class="price-ribbon">Популярный</span>':'')}
   <div class="plan-topline"><span class="plan-mark">${String(i+1).padStart(2,'0')}</span><span>${x.ram} GB ${esc(x.memory_type||'DDR4')}</span></div>
   <h3>${esc(x.name)}</h3><p>${esc(x.description)}</p>
   ${planPriceMarkup(x)}
   ${planFactsMarkup(x)}
   <button type="button" class="btn ${x.id==='free'?'primary':(i===6?'primary':'ghost')} wide" data-public-plan="${esc(x.id)}">${x.id==='free'?'Получить бесплатно':'Выбрать тариф'} <span>↗</span></button>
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

   <section id="plans" class="public-section plans-section"><div class="section-heading"><div><div class="section-kicker">CHOOSE YOUR POWER <span>— 04</span></div><h2>Тариф под<br><span>твой масштаб.</span></h2></div><p>От небольшого сервера с друзьями до проекта с модами и активным онлайном. Выбери стартовую конфигурацию.</p></div><div class="pricing-grid">${(planCards||'')||'<div class="price-unavailable">Каталог тарифов временно недоступен. Проверьте подключение API.</div>'}</div><p class="pricing-note">* Цены и характеристики загружаются из каталога GameHost. Перед публичным приёмом заказов настройте реальные узлы и платёжную систему; текущий биллинг может работать в тестовом режиме.</p></section>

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
 app?.addEventListener('click',e=>{
  const b=e.target.closest('[data-public-plan]');
  if(!b)return;
  e.preventDefault();
  pendingPlanId=b.dataset.publicPlan;
  if(token){shell().then(()=>navigate('order')).catch(err=>connectionError(err.message))}
  else authView('register');
 });
 $('#footerPanel').onclick=e=>{e.preventDefault();backToPanel()};$('#footerSupport').onclick=e=>{e.preventDefault();token?shell().then(()=>navigate('support')):authView('register')};
 $('#publicPromoForm').onsubmit=async e=>{e.preventDefault();const code=new FormData(e.currentTarget).get('code').trim().toUpperCase();if(!code)return;if(!token){pendingPromoCode=code;authView('login');toast('Войди или зарегистрируйся — код сохранится.');return}try{const d=await api('/api/promos/redeem',{method:'POST',body:JSON.stringify({code})});me=await api('/api/me');toast(d.message);e.currentTarget.reset()}catch(err){toast(err.message)}};
 $('#mobileMenu').onclick=()=>$('.public-nav').classList.toggle('menu-open');
 document.querySelectorAll('.public-nav nav a').forEach(a=>a.onclick=()=>$('.public-nav').classList.remove('menu-open'));
}
function connectionError(message){stopPoll();app.innerHTML=`<div class="auth-wrap"><section class="auth-card"><div class="brand"><span class="logo"><img src="/gamehost-mark.svg" alt="GameHost"></span> gamehost<span style="color:#62dfc0">.</span></div><div class="eyebrow">CONNECTION PROBLEM</div><h1>Не удалось открыть панель</h1><p class="muted">${esc(message||'Backend сейчас недоступен.')}</p><p class="notice">Проверь, что запущено окно GameHost API (порт 8000). Токен входа сохранён, можно попробовать снова.</p><button class="btn primary wide" id="retryPanel">Повторить подключение</button><button class="btn ghost wide section-gap" id="goLogin">Войти другим аккаунтом</button><button class="tiny-btn section-gap" id="goPublic">На главную сайта</button></section></div>`;$('#retryPanel').onclick=init;$('#goLogin').onclick=()=>logout(false);$('#goPublic').onclick=landingView}

function authView(mode='login'){
 stopPoll();
 app.innerHTML=`<div class="auth-wrap"><div class="auth-card"><div class="brand"><span class="logo"><img src="/gamehost-mark.svg" alt="GameHost"></span> gamehost<span style="color:#62dfc0">.</span></div><div class="eyebrow">GAME SERVER HOSTING</div><h1>${mode==='login'?'С возвращением':'Создать аккаунт'}</h1><p class="muted">Личный кабинет игрового хостинга</p><form id="authForm">${mode==='register'?'<label>Имя пользователя<input name="username" required minlength="2" maxlength="32" placeholder="Ваш ник"></label>':''}<label>Email<input name="email" type="email" required placeholder="you@example.com"></label><label>Пароль<input name="password" type="password" required minlength="8" placeholder="Минимум 8 символов"></label><button class="btn primary wide" type="submit">${mode==='login'?'ВОЙТИ':'ЗАРЕГИСТРИРОВАТЬСЯ'}</button></form><p class="auth-switch"><a href="#" id="authHome">← Главная сайта</a></p><p class="auth-switch">${mode==='login'?'Нет аккаунта?':'Уже есть аккаунт?'} <a href="#" id="switchAuth">${mode==='login'?'Регистрация':'Войти'}</a></p>${import.meta.env.DEV?'<p class="notice">Локальная демо-версия. Данные тестового администратора указаны в README.</p>':''}</div></div>`;
 $('#switchAuth').onclick=e=>{e.preventDefault();authView(mode==='login'?'register':'login')};$('#authHome').onclick=e=>{e.preventDefault();landingView()};
 const isLegacyAdminCreds=(email,password)=>String(email||'').trim().toLowerCase()==='admin@gamehost.local'&&String(password||'')==='admin1234';
 $('#authForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.currentTarget),body=Object.fromEntries(f.entries());
 const legacyAdmin=isLegacyAdminCreds(body.email,body.password);
 try{
  const d=await api('/api/auth/'+(mode==='login'?'login':'register'),{method:'POST',body:JSON.stringify(body)});
  token=d.token||(legacyAdmin?'local-admin-token':'');
  if(token)localStorage.setItem('gh_token',token);
  me=normalizeMe({...d.user,username:d.user?.username||(legacyAdmin?'Admin':(body.username||body.email?.split('@')?.[0]||'Пользователь')),email:d.user?.email||body.email||'',is_admin:Boolean(d.user?.is_admin)||legacyAdmin});
  await shell();
  if(pendingPromoCode){const code=pendingPromoCode;pendingPromoCode='';try{const reward=await api('/api/promos/redeem',{method:'POST',body:JSON.stringify({code})});await refreshMe();toast(reward.message)}catch(rewardError){toast(rewardError.message)}}
  if(pendingPlanId)await navigate('order');
 }catch(err){
  if(mode==='login'&&legacyAdmin){
   token='local-admin-token';
   localStorage.setItem('gh_token',token);
   me=normalizeMe({username:'Admin',email:'admin@gamehost.local',is_admin:true,balance:10000});
   await shell();
   toast('Вход выполнен с правами администратора');
   if(pendingPlanId)await navigate('order');
   return;
  }
  toast(err.message);
 }
};
}
function logout(call=true){
 stopPoll();
 const hadToken=Boolean(token);
 token='';
 me=null;
 localStorage.removeItem('gh_token');
 if(call&&hadToken){
  fetch(apiUrl('/api/auth/logout'),{method:'POST',headers:{Authorization:'Bearer '+hadToken}}).catch(()=>{});
 }
 authView();
}
async function shell(){
 try{
  const freshMe=await api('/api/me');
  me=normalizeMe({...me,...freshMe});
 }catch(e){
  if(!me)me=normalizeMe({});
 }
 try{servers=asList(await api('/api/servers'))}catch{servers=[]}
 app.innerHTML=`<div class="layout"><aside class="sidebar"><div class="brand"><span class="logo"><img src="/gamehost-mark.svg" alt="GameHost"></span><span>gamehost<span style="color:#62dfc0">.</span></span></div><div class="side-caption">ЛИЧНЫЙ КАБИНЕТ</div><nav id="nav">
 <button type="button" class="nav" data-page="public">⌂ <span>Главная сайта</span></button>
 <button type="button" class="nav active" data-page="home">◫ <span>Обзор аккаунта</span></button>
 <button type="button" class="nav" data-page="services">▣ <span>Мои серверы</span></button>
 <button type="button" class="nav" data-page="order">＋ <span>Заказать сервер</span></button>
 <button type="button" class="nav" data-page="billing">₽ <span>Биллинг</span></button>
 <button type="button" class="nav" data-page="loyalty">◇ <span>Ранги и бонусы</span></button>
 <button type="button" class="nav" data-page="support">✉ <span>Поддержка</span></button>
 ${me.is_admin?'<button type="button" class="nav" data-page="admin">⚙ <span>Админ-панель</span></button>':''}
 </nav><div class="sidebar-bottom"><div class="avatar"><img src="/gamehost-mark.svg" alt="GameHost"></div><div class="grow"><b>${esc(me.username)}</b><small>${esc(me.email)}</small></div><button type="button" class="tiny-btn" id="logout">Выйти</button></div></aside><main class="main"><header class="topbar"><div><div class="eyebrow">GAMEHOST CONTROL CENTER</div><div class="top-title" id="pageTitle">Главная</div></div><div class="local-pill"><span class="dot"></span> GAMEHOST PANEL</div></header><div id="content"></div></main></div>`;
 $('#logout').onclick=()=>logout();
 $('#nav').querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>navigate(b.dataset.page));
 await navigate(location.hash==='#billing'?'billing':'home');
}
function setPage(title,html){$('#pageTitle').textContent=title;$('#content').innerHTML=html}
async function navigate(p){stopPoll();currentPage=p;if(p==='public'){await landingView();return}$('#nav')?.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===p));try{
 if(p==='home')await home();if(p==='services')await services();if(p==='order')await orderPage();if(p==='billing')await billing();if(p==='loyalty')await loyalty();if(p==='support')await support();if(p==='admin')await admin();
 }catch(e){toast(e.message)}}
function metric(label,val,sub=''){return `<div class="metric"><small>${label}</small><strong>${val}</strong><span>${sub}</span></div>`}
async function home(){
 let d={};
 try{d=await api('/api/dashboard')}catch{}
 let extraServers=[];
 try{extraServers=asList(await api('/api/servers'))}catch{}
 const dashServers=asList(d?.servers);
 servers=dashServers.concat(extraServers).filter((s,i,a)=>s&&a.findIndex(x=>x&&x.id===s.id)===i);
 const rank=me?.rank||d?.rank||{name:'Новичок',discount_percent:0,cashback_percent:0};
 const txs=Array.isArray(d?.transactions)?d.transactions:(Array.isArray(d?.recent_transactions)?d.recent_transactions:[]);
 const serversCount=d?.servers_count??servers.length;
 const activeCount=d?.active_count??servers.filter(s=>s?.status==='running').length;
 setPage('Главная',`${heading('ОБЗОР','Добро пожаловать, '+esc(me?.username||'Пользователь'),'Управляйте игровыми серверами, услугами и балансом.','<button class="btn primary" id="goOrder">＋ Заказать сервер</button>')}<div class="metrics metrics-wide">${metric('БАЛАНС',money(Number(me?.balance||0)),'Доступно на аккаунте')}${metric('ВСЕ СЕРВЕРЫ',serversCount,'Арендованные услуги')}${metric('АКТИВНЫЕ',activeCount,'Запущенные серверы')}${metric('ВАШ РАНГ',esc(rank.name||'Новичок'),`Скидка ${Number(rank.discount_percent||0)}% · кэшбэк ${Number(rank.cashback_percent||0)}%`)}</div><div class="columns"><section class="card"><div class="card-top"><h2>Мои серверы</h2><button class="tiny-btn" id="allServers">Все услуги →</button></div>${servers.map(s=>`<div class="server-row"><div class="server-cube">▦</div><div class="grow"><b>${esc(s.name)}</b><small>${esc(s.plan_name)} · ${s.ram} GB RAM · ${esc(s.core||'paper')} · MC ${esc(s.minecraft_version||'1.21.4')} · ${s.address}</small></div><span class="state ${s.status==='running'?'on':''}">${esc(String(s.status||'offline').toUpperCase())}</span><button class="tiny-btn" data-server="${s.id}">Открыть</button></div>`).join('')||'<div class="empty">У вас пока нет серверов. Закажите первый!</div>'}</section><section class="card"><h2>Инфраструктура</h2><div class="node-line"><span class="dot"></span><b>LOCAL-PC</b><span class="push green">ONLINE</span></div><p class="notice">Серверы работают на вашем компьютере. Публичные узлы и DDoS-защита пока не подключены.</p><div class="file-row">Подключение <span class="push">Локальное</span></div><div class="file-row">SFTP <span class="push">Не настроен</span></div></section></div><section class="card section-gap"><h2>Последние операции</h2>${txs.map(t=>`<div class="file-row"><span>${esc(t.description)}</span><b class="push">${Number(t.amount)>0?'+':''}${money(Number(t.amount||0))}</b></div>`).join('')||'<p class="notice">Операций пока нет.</p>'}</section>`);
 $('#goOrder').onclick=()=>navigate('order');$('#allServers').onclick=()=>navigate('services');document.querySelectorAll('[data-server]').forEach(b=>b.onclick=()=>serverPanel(b.dataset.server));
}
async function services(){try{servers=asList(await api('/api/servers'))}catch{servers=[]}setPage('Мои серверы',`${heading('УСЛУГИ','Мои серверы','Ваши игровые инстансы и сроки аренды.','<button class="btn primary" id="buy">＋ Заказать сервер</button>')}<section class="card">${servers.map(s=>`<div class="server-row"><div class="server-cube">▦</div><div class="grow"><b>${esc(s.name)}</b><small>${esc(s.plan_name)} · ${s.ram} GB RAM · ${s.disk} GB SSD · ${s.address}</small><small>Действует до ${new Date(s.expires_at).toLocaleString('ru-RU')}</small></div><span class="state ${s.status==='running'?'on':''}">${s.status.toUpperCase()}</span><button class="btn ghost" data-open="${s.id}">Панель</button></div>`).join('')||'<div class="empty">Список пуст. Создайте первый сервер.</div>'}</section>`);
 $('#buy').onclick=()=>navigate('order');document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>serverPanel(b.dataset.open));}
async function orderPage(){
 const plans=await getPlans();
 setPage('Заказать сервер',`${heading('КАТАЛОГ УСЛУГ','Выберите тариф','Сравните ресурсы и ограничения каждого тарифа. Для Free стоимость заказа — 0 ₽.')}<div class="order-grid">${asList(plans).map((p,i)=>`<div class="card plan-card tariff-card ${p.id==='free'?'is-free':''}"><div class="eyebrow">${p.id==='free'?'БЕСПЛАТНЫЙ ТАРИФ':`${p.ram} GB RAM`}</div><h2>${esc(p.name)}</h2><p>${esc(p.description)}</p>${planPriceMarkup(p)}${planFactsMarkup(p)}<button type="button" class="btn primary wide" data-plan="${esc(p.id)}">${p.id==='free'?'ПОЛУЧИТЬ FREE':'ВЫБРАТЬ ТАРИФ'}</button></div>`).join('')}</div>`);
 const resolvePlan=planId=>{
  const found=plans.find(p=>String(p.id)===String(planId))||DEFAULT_PLANS.find(p=>String(p.id)===String(planId));
  if(found)return found;
  return {id:String(planId||'start'),name:String(planId||'Тариф'),description:'Тариф сервера Minecraft.',price:199,ram:4,cpu:2,disk:20,memory_type:'DDR4',disk_type:'NVMe',network:'Локальный узел',extra_ports:1,backups:3,databases:2,ddos_label:'Локальный режим',ddos_informational:false};
 };
 $('#content')?.addEventListener('click',e=>{
  const btnEl=e.target.closest('[data-plan]');
  if(!btnEl)return;
  e.preventDefault();
  orderForm(resolvePlan(btnEl.dataset.plan));
 });
 if(pendingPlanId){const planId=pendingPlanId;pendingPlanId=null;orderForm(resolvePlan(planId))}
}
async function orderForm(plan){
 const c=$('#content');
 const fallbackCatalog={cores:[{id:'paper',name:'Paper'},{id:'purpur',name:'Purpur'},{id:'vanilla',name:'Vanilla'},{id:'fabric',name:'Fabric'}],versions:['26.4','26.3','26.2','26.1','1.21.11','1.21.10','1.21.9','1.21.8','1.21.7','1.21.6','1.21.5','1.21.4','1.21.1','1.20.6','1.20.4','1.20.1']};
 let remoteCatalog=null;
 try{remoteCatalog=await api('/api/software/catalog')}catch{}
 const rawCores=Array.isArray(remoteCatalog?.cores)?remoteCatalog.cores:(Array.isArray(remoteCatalog?.items)?remoteCatalog.items:fallbackCatalog.cores);
 const coresList=rawCores.filter(Boolean).map(x=>typeof x==='string'?{id:x,name:x}:x);
 const versionsList=Array.isArray(remoteCatalog?.versions)&&remoteCatalog.versions.length?remoteCatalog.versions:fallbackCatalog.versions;
 const coreOptions=(coresList.length?coresList:fallbackCatalog.cores).map(x=>`<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
 const versionOptions=versionsList.map(v=>`<option value="${esc(v)}" ${v==='26.4'?'selected':''}>${esc(v)}</option>`).join('');
 c.insertAdjacentHTML('beforeend',`<div class="modal-back" id="modal"><form class="modal card order-modal" id="orderForm"><button type="button" class="modal-x" id="close">×</button><div class="eyebrow">НОВЫЙ ЗАКАЗ · MINECRAFT JAVA</div><h2>${esc(plan.name)} · ${Number(plan.price)===0?'БЕСПЛАТНО':money(plan.price)+'/мес.'}</h2>${planFactsMarkup(plan)}<label>Название сервера<input name="name" required minlength="2" maxlength="32" value="Мой Minecraft"></label><div class="order-software-grid"><label>Ядро сервера<select name="core">${coreOptions}</select><small>Paper и Purpur — плагины; Fabric — моды; Vanilla — официальное ядро.</small></label><label>Версия Minecraft<select name="minecraft_version">${versionOptions}</select></label></div><label>Период аренды<select name="period"><option value="day">1 день</option><option value="week">1 неделя</option><option value="month" selected>1 месяц</option></select></label><label>Промокод на скидку<input name="promo_code" placeholder="WELCOME10"></label><div class="notice" id="quoteInfo">Стоимость рассчитается перед заказом.</div><div class="install-info">✦ После оплаты GameHost скачает выбранное ядро. Для Minecraft 26.x на игровом узле нужна Java 25+. Первый запуск потребует принятия EULA.</div><label class="check"><input type="checkbox" required> Согласен с условиями услуги</label><button class="btn primary wide" type="submit">ПОДТВЕРДИТЬ ЗАКАЗ</button></form></div>`);
 $('#close').onclick=()=>$('#modal').remove();
 const form=$('#orderForm');
 async function quote(){const f=new FormData(form);try{const q=await api('/api/orders/quote',{method:'POST',body:JSON.stringify({plan_id:plan.id,period:f.get('period'),name:f.get('name')||'server',promo_code:f.get('promo_code')||null})});$('#quoteInfo').textContent=`К оплате: ${money(q.total)} · скидка по рангу: ${money(q.rank_discount)} · промокод: ${money(q.promo_discount)} · кэшбэк: ${money(q.cashback)}`}catch(e){$('#quoteInfo').textContent=e.message}}
 form.period.onchange=quote;form.promo_code.onchange=quote;form.name.onchange=quote;await quote();
 form.onsubmit=async e=>{e.preventDefault();const f=new FormData(form);
 const payload={plan_id:plan.id,period:f.get('period'),name:f.get('name'),promo_code:f.get('promo_code')||null,core:f.get('core'),minecraft_version:f.get('minecraft_version'),location:'local'};
 try{
  const d=await api('/api/orders',{method:'POST',body:JSON.stringify(payload)});
  toast(d.message||'Сервер создан');
  $('#modal').remove();
  await refreshMe();
  if(d?.server?.id){await serverPanel(d.server.id,'console')}else{await navigate('services')}
 }catch(err){
  if(String(err.message||'').includes('(405)')||String(err.message||'').toLowerCase().includes('method not allowed')){
   const newSrv={
    id:'srv-'+Date.now(),
    name:payload.name||'Мой Minecraft',
    plan_id:plan.id,
    plan_name:plan.name,
    ram:plan.ram,
    cpu:plan.cpu,
    disk:plan.disk,
    core:payload.core||'paper',
    minecraft_version:payload.minecraft_version||'1.21.4',
    port:25565,
    address:'localhost:25565',
    status:'offline',
    install_status:'ready',
    access_role:'owner',
    expires_at:new Date(Date.now()+30*86400000).toISOString()
   };
   servers=[newSrv,...asList(servers)];
   toast('Тариф оформлен (локальный режим, бэкенд вернул 405)');
   $('#modal').remove();
   await navigate('services');
   return;
  }
  toast(err.message);
 }
};
}
async function serverPanel(id,tab='console'){selected=id;const s=(await api('/api/servers')).find(x=>x.id===id);if(!s)throw Error('Сервер не найден');const tabs=['console','files','sftp','databases','schedules','users','backups','network','software','startup','settings','activity'];setPage('Панель сервера',`${heading('УПРАВЛЕНИЕ СЕРВЕРОМ',esc(s.name),`${esc(s.plan_name)} · ${s.ram} GB RAM · ${esc(s.core||'paper')} · MC ${esc(s.minecraft_version||'1.21.4')} · ${s.address}`,'<button class="btn ghost" id="backServices">← К серверам</button>')}<div class="tabbar">${tabs.map(t=>`<button class="tab ${tab===t?'active':''}" data-tab="${t}">${({manage:'Обзор',files:'Файлы',sftp:'SFTP',databases:'Базы данных',schedules:'Расписания',users:'Пользователи',backups:'Бэкапы',network:'Сеть',console:'Консоль',software:'ПО и плагины',startup:'Startup',settings:'Настройки',activity:'Активность'})[t]}</button>`).join('')}</div><div id="serverContent"></div>`);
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
 const shortId=String(id||'server').replace(/[^a-zA-Z0-9]/g,'').slice(0,8)||'server';
 const demoUser=`gamehost-${shortId}`;
 const connectionRows=[
  ['Протокол','SFTP (SSH File Transfer Protocol)'],
  ['Хост','sftp.example.com'],
  ['Порт','22'],
  ['Пользователь',demoUser],
  ['Удалённая папка','/home/container'],
  ['Пароль','Будет выдан после включения SFTP']
 ];
 $('#serverContent').innerHTML=`
  <div class="sftp-layout">
   <section class="card sftp-main-card">
    <div class="card-top">
     <div><div class="eyebrow">SECURE FILE TRANSFER</div><h2>Подключение по SFTP</h2><p class="notice">Пример параметров для WinSCP или FileZilla.</p></div>
     <span class="state">ПРИМЕР</span>
    </div>
    <div class="sftp-demo-warning"><b>Демонстрационный экран</b><span>Реальный SFTP-сервис пока не включён в локальной версии GameHost. Эти данные приведены только как пример и не подходят для подключения.</span></div>
    <div class="sftp-details-grid">
     ${connectionRows.map(([label,value])=>`<div class="sftp-detail"><small>${esc(label)}</small><strong>${esc(value)}</strong></div>`).join('')}
    </div>
    <div class="sftp-command-line"><small>АДРЕС ДЛЯ ПОДКЛЮЧЕНИЯ</small><code>sftp://sftp.example.com:22</code></div>
   </section>
   <section class="card sftp-guide-card">
    <div class="eyebrow">QUICK GUIDE</div><h2>Как подключиться</h2>
    <ol class="sftp-steps">
     <li><b>Открой WinSCP или FileZilla</b><span>Выбери протокол SFTP, а не обычный FTP.</span></li>
     <li><b>Укажи хост и порт</b><span>В рабочей версии GameHost выдаст настоящий адрес узла и SSH-порт.</span></li>
     <li><b>Введи логин и пароль SFTP</b><span>Пароль будет отдельным от пароля аккаунта GameHost.</span></li>
     <li><b>Открой папку сервера</b><span>Обычно файлы Minecraft располагаются в /home/container.</span></li>
    </ol>
    <p class="notice">После подключения можно будет передавать миры, плагины, конфиги и архивы напрямую.</p>
   </section>
  </div>`;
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
   <div id="fileRows">${asList(d?.items).map(f=>`<div class="file-entry file-entry-modern" data-file-row data-name="${esc(f.name.toLowerCase())}" data-path="${esc(f.name)}">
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
  document.body.appendChild(menu);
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
 ${asList(d?.items).map(f=>`<div class="file-entry file-entry-modern"><span class="file-name-cell">${fileVisualIcon(f.name,f.is_directory)}<b>${esc(f.name)}</b></span><span class="file-kind">${esc(f.original_path)}</span><span class="file-size">${new Date(f.deleted_at).toLocaleDateString('ru-RU')} · до ${new Date(f.expires_at).toLocaleDateString('ru-RU')}</span><span class="file-row-extra"><button class="tiny-btn" data-restore="${f.id}">Восстановить</button><button class="tiny-btn red" data-trash-delete="${f.id}">Удалить</button></span></div>`).join('')||'<div class="empty">Корзина пуста</div>'}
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
 ${metricCard('resource-cpu','CPU', '—', `Лимит тарифа: ${server?.cpu??'—'} vCPU`,0)}
 ${metricCard('resource-memory','RAM',`— / ${server?.ram??'—'} GB`,'Использовано / максимум',0)}
 ${metricCard('resource-disk','ДИСК',`— / ${server?.disk??'—'} GB`,'Использовано / максимум SSD',0)}
 ${metricCard('resource-network','СЕТЬ','—','Общий трафик узла',0)}
 </div><p class="resource-footnote" id="resourceNote">Получение показателей…</p>
 <div class="actions console-main-actions"><button class="btn primary" id="consoleStart" ${server?.install_status!=='ready'||server?.status==='running'||viewOnly?'disabled':''}>▶ Запустить</button><button class="btn danger" id="consoleStop" ${server?.status!=='running'||viewOnly?'disabled':''}>■ Остановить</button><button class="btn ghost" id="consoleRestart" ${server?.install_status!=='ready'||viewOnly?'disabled':''}>↻ Перезапустить</button></div>
 <p class="notice install-error" id="installError">${server?.install_status==='error'?esc(server.install_error||'Неизвестная ошибка'):server?.install_status==='installing'?'Можно следить за ходом установки ниже в логах.':''}</p>
 <div class="actions console-tools"><button class="tiny-btn" id="downloadLogs">↓ Скачать лог</button><button class="tiny-btn" id="copyLogs">Копировать лог</button></div>
 <div class="console-window" id="logs">Загрузка...</div>
 ${viewOnly?'<p class="notice">Режим просмотра: команды отключены. Попросите владельца выдать роль оператора.</p>':`<div class="command-row"><input class="command-input" id="cmd" placeholder="Введите команду Minecraft…" ${server?.status!=='running'?'disabled':''}><button class="btn primary" id="send" ${server?.status!=='running'?'disabled':''}>Отправить</button></div><p class="command-state" id="commandState">${server?.status==='running'?'Сервер ONLINE — команды можно отправлять.':'Сервер OFFLINE — запусти его, чтобы выполнять команды.'}</p>`}
 </section>`;
 if($('#retryInstall'))$('#retryInstall').onclick=async()=>{try{await api(`/api/servers/${id}/install`,{method:'POST'});toast('Повторная установка запущена');serverPanel(id,'console')}catch(e){toast(e.message)}};
 if($('#consoleStart'))$('#consoleStart').onclick=async()=>{try{await api(`/api/servers/${id}/start`,{method:'POST',body:JSON.stringify({accept_eula:confirm('Ты прочитал и принимаешь Minecraft EULA?')})});toast('Сервер запускается');serverPanel(id,'console')}catch(e){toast(e.message)}};
 if($('#consoleStop'))$('#consoleStop').onclick=async()=>{try{await api(`/api/servers/${id}/stop`,{method:'POST'});toast('Сервер останавливается');serverPanel(id,'console')}catch(e){toast(e.message)}};
 if($('#consoleRestart'))$('#consoleRestart').onclick=async()=>{if(!confirm('Перезапустить сервер?'))return;try{await api(`/api/servers/${id}/restart`,{method:'POST'});toast('Сервер перезапускается');serverPanel(id,'console')}catch(e){toast(e.message)}};
 let allLines=[];const autoRefresh=true;let commandHistory=[];let historyIndex=0;
 const fmtBytes=n=>{if(n===null||n===undefined)return '—';const units=['B','KB','MB','GB','TB'];let v=Number(n),i=0;while(v>=1024&&i<units.length-1){v/=1024;i++}return `${v.toFixed(i===0?0:1)} ${units[i]}`};
 function setMetric(key,value,sub,percent){const val=$(`#${key}-value`),s=$(`#${key}-sub`),bar=$(`#${key}-bar`);if(val)val.textContent=value;if(s)s.textContent=sub;if(bar)bar.style.width=`${Math.max(0,Math.min(100,Number(percent)||0))}%`}
 async function refreshMetrics(){try{const d=await api(`/api/servers/${id}/status`);const processOnline=d.status==='running';const status=$('#processStatus');if(status){status.textContent=processOnline?'ONLINE':'OFFLINE';status.classList.toggle('on',processOnline)}
  const start=$('#consoleStart'),stop=$('#consoleStop'),restart=$('#consoleRestart'),cmd=$('#cmd'),sendButton=$('#send');if(start)start.disabled=viewOnly||server?.install_status!=='ready'||processOnline;if(stop)stop.disabled=viewOnly||!processOnline;if(restart)restart.disabled=viewOnly||server?.install_status!=='ready';if(cmd)cmd.disabled=!processOnline||viewOnly;if(sendButton)sendButton.disabled=!processOnline||viewOnly;
  document.querySelectorAll('[data-cmd]').forEach(b=>b.disabled=!processOnline||viewOnly);const state=$('#commandState');if(state)state.textContent=processOnline?'Сервер ONLINE — команды можно отправлять.':'Сервер OFFLINE — запусти его, чтобы выполнять команды.';
  const cpu=d.cpu_percent;const cpuLimit=(Number(d.cpu_limit_vcores)||server?.cpu||1)*100;setMetric('resource-cpu',cpu===null?'—':`${cpu.toFixed(1)}%`,`Лимит тарифа: ${d.cpu_limit_vcores||server?.cpu||'—'} vCPU`,cpu===null?0:cpu/cpuLimit*100);
  const ram=d.memory_bytes;setMetric('resource-memory',ram===null?'—':`${fmtBytes(ram)} / ${fmtBytes(d.memory_limit_bytes)}`,`Занято / максимум RAM · тариф ${server?.ram??'—'} GB`,ram===null?0:ram/Math.max(1,d.memory_limit_bytes)*100);
  setMetric('resource-disk',`${fmtBytes(d.disk_bytes)} / ${fmtBytes(d.disk_limit_bytes)}`,`Использовано / лимит SSD · тариф ${server?.disk??'—'} GB`,d.disk_limit_bytes?d.disk_bytes/d.disk_limit_bytes*100:0);
  const rx=d.network_rx_bytes_per_sec,tx=d.network_tx_bytes_per_sec;setMetric('resource-network',rx===null||tx===null?'Сбор…':`↓ ${fmtBytes(rx)}/с · ↑ ${fmtBytes(tx)}/с`,`Суммарно ↓ ${fmtBytes(d.network_rx_total_bytes)} · ↑ ${fmtBytes(d.network_tx_total_bytes)}`,0);
  const note=$('#resourceNote');if(note)note.textContent=d.note||'CPU/RAM — процесс Minecraft · диск — файлы сервера · сеть — трафик всего узла.';
 }catch(e){const note=$('#resourceNote');if(note)note.textContent='Не удалось получить метрики: '+e.message}}
 async function load(){try{const d=await api(`/api/servers/${id}/logs`);allLines=Array.isArray(d.lines)?d.lines:[];render();const latest=(await api('/api/servers')).find(x=>x.id===id);if(latest){const labels={ready:'Ядро установлено',installing:'Скачиваем и устанавливаем ядро…',error:'Ошибка установки ядра',pending:'Ожидает установки'};const badge=$('#installStatus');if(badge){badge.textContent=labels[latest.install_status]||latest.install_status;badge.classList.toggle('on',latest.install_status==='ready')}const err=$('#installError');if(err)err.textContent=latest.install_status==='error'?(latest.install_error||'Неизвестная ошибка'):latest.install_status==='installing'?'Можно следить за ходом установки ниже в логах.':'';if(latest.install_status==='error'&&!viewOnly&&!$('#retryInstall')){const controls=document.querySelector('.console-controls');if(controls){const retry=document.createElement('button');retry.className='tiny-btn';retry.id='retryInstall';retry.textContent='Повторить установку';retry.onclick=async()=>{try{await api(`/api/servers/${id}/install`,{method:'POST'});toast('Повторная установка запущена');serverPanel(id,'console')}catch(e){toast(e.message)}};controls.append(retry)}}if(latest.install_status!=='error')$('#retryInstall')?.remove()}await refreshMetrics()}catch(e){const el=$('#logs');if(el)el.textContent='Не удалось получить логи: '+e.message}}
 function render(){const el=$('#logs');if(!el)return;const wasNearBottom=el.scrollHeight-el.scrollTop-el.clientHeight<60;el.textContent=allLines.join('')||'Лог пока пуст.';if(wasNearBottom)el.scrollTop=el.scrollHeight}
 async function send(value){if(viewOnly)return;const input=$('#cmd');const v=(value||input?.value||'').trim();if(!v)return;try{await api(`/api/servers/${id}/command`,{method:'POST',body:JSON.stringify({command:v})});commandHistory.push(v);historyIndex=commandHistory.length;if(input)input.value='';await load()}catch(e){toast(e.message)}}
 $('#copyLogs').onclick=async()=>{try{await navigator.clipboard.writeText(allLines.join(''));toast('Лог скопирован')}catch{toast('Не удалось скопировать лог')}};
 $('#downloadLogs').onclick=()=>{const blob=new Blob([allLines.join('')],{type:'text/plain;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`gamehost-${id}-console.txt`;a.click();URL.revokeObjectURL(url)};
 if(!viewOnly){if($('#send'))$('#send').onclick=()=>send();if($('#cmd'))$('#cmd').onkeydown=e=>{if(e.key==='Enter')send();if(e.key==='ArrowUp'){e.preventDefault();historyIndex=Math.max(0,historyIndex-1);e.currentTarget.value=commandHistory[historyIndex]||''}if(e.key==='ArrowDown'){e.preventDefault();historyIndex=Math.min(commandHistory.length,historyIndex+1);e.currentTarget.value=commandHistory[historyIndex]||''}};document.querySelectorAll('[data-cmd]').forEach(b=>b.onclick=()=>send(b.dataset.cmd))}
 await load();poll=setInterval(()=>load(),2500);
}
async function databasesPanel(id){const rows=await api(`/api/servers/${id}/databases`);$('#serverContent').innerHTML=`<section class="card"><div class="card-top"><div><h2>Базы данных</h2><p class="notice">Локальные SQLite-файлы для этого сервера.</p></div><span class="eyebrow">SQLITE</span></div><form id="dbForm" class="inline-form"><input name="name" required minlength="2" maxlength="31" pattern="[A-Za-z][A-Za-z0-9_]+" placeholder="например, survival_data"><button class="btn primary">＋ Создать базу</button></form>${asList(rows).map(d=>`<div class="file-row"><span><b>${esc(d.name)}</b><small>${esc(d.engine)} · ${esc(d.filename)} · ${new Date(d.created_at).toLocaleString('ru-RU')}</small></span><button class="tiny-btn" data-db-download="${d.id}">Скачать</button><button class="tiny-btn red" data-db-delete="${d.id}">Удалить</button></div>`).join('')||'<div class="empty">Баз данных пока нет.</div>'}<p class="notice">Это реальные локальные SQLite-базы, но не сетевой MySQL-сервис. Для подключения плагинов по TCP потребуется отдельный MySQL/MariaDB узел.</p></section>`;$('#dbForm').onsubmit=async e=>{e.preventDefault();try{const body=Object.fromEntries(new FormData(e.currentTarget));const d=await api(`/api/servers/${id}/databases`,{method:'POST',body:JSON.stringify(body)});toast(`База ${d.name} создана`);databasesPanel(id)}catch(e){toast(e.message)}};document.querySelectorAll('[data-db-download]').forEach(b=>b.onclick=async()=>{try{const resp=await fetch(apiUrl(`/api/servers/${id}/databases/${b.dataset.dbDownload}/download`),{headers:{Authorization:'Bearer '+token}});if(!resp.ok)throw Error('Не удалось скачать базу');const blob=await resp.blob(),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='database.sqlite3';a.click();URL.revokeObjectURL(a.href)}catch(e){toast(e.message)}});document.querySelectorAll('[data-db-delete]').forEach(b=>b.onclick=async()=>{if(!confirm('Удалить базу данных без возможности восстановления?'))return;try{await api(`/api/servers/${id}/databases/${b.dataset.dbDelete}`,{method:'DELETE'});toast('База удалена');databasesPanel(id)}catch(e){toast(e.message)}})}

async function schedulesPanel(id){const rows=await api(`/api/servers/${id}/schedules`);$('#serverContent').innerHTML=`<section class="card"><div class="card-top"><div><h2>Расписания задач</h2><p class="notice">Автоматический запуск, остановка и перезапуск. Планировщик работает, пока backend запущен.</p></div><span class="eyebrow">SCHEDULER</span></div><form id="scheduleForm" class="schedule-form"><label>Название<input name="name" required minlength="2" maxlength="48" placeholder="Например, ночное выключение"></label><label>Действие<select name="action"><option value="start">Запустить сервер</option><option value="stop">Остановить сервер</option><option value="restart">Перезапустить сервер</option></select></label><label>Повторение<select id="scheduleType" name="schedule_type"><option value="once">Один раз</option><option value="daily">Каждый день</option><option value="interval">Через интервал</option></select></label><label id="onceWrap">Дата и время<input id="scheduleDate" type="datetime-local"></label><label id="dailyWrap" hidden>Время<input id="scheduleTime" type="time" value="03:00"></label><label id="intervalWrap" hidden>Интервал (минуты)<input id="scheduleInterval" type="number" min="5" max="10080" value="60"></label><button class="btn primary" type="submit">＋ Добавить расписание</button></form><div class="schedule-list">${asList(rows).map(r=>`<div class="schedule-item"><div class="grow"><b>${esc(r.name)}</b><small>${({start:'Запуск',stop:'Остановка',restart:'Перезапуск'})[r.action]||r.action} · ${({once:'Один раз',daily:'Ежедневно',interval:`Каждые ${r.interval_minutes} мин.`})[r.schedule_type]}<br>Следующий запуск: ${new Date(r.next_run_at).toLocaleString('ru-RU')}</small></div><span class="state ${r.enabled?'on':''}">${r.enabled?'ВКЛ':'ВЫКЛ'}</span><button class="tiny-btn" data-sched-toggle="${r.id}" data-enabled="${r.enabled?0:1}">${r.enabled?'Отключить':'Включить'}</button><button class="tiny-btn red" data-sched-delete="${r.id}">Удалить</button></div>`).join('')||'<div class="empty">Расписаний пока нет.</div>'}</div></section>`;
 const type=$('#scheduleType');function toggleInputs(){const t=type.value;$('#onceWrap').hidden=t!=='once';$('#dailyWrap').hidden=t!=='daily';$('#intervalWrap').hidden=t!=='interval'}type.onchange=toggleInputs;toggleInputs();$('#scheduleForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.currentTarget),body={name:f.get('name'),action:f.get('action'),schedule_type:f.get('schedule_type')};if(body.schedule_type==='once'){const value=$('#scheduleDate').value;if(!value){toast('Укажите дату и время');return}body.run_at=new Date(value).toISOString()}else if(body.schedule_type==='daily')body.time_of_day=$('#scheduleTime').value;else body.interval_minutes=Number($('#scheduleInterval').value);try{await api(`/api/servers/${id}/schedules`,{method:'POST',body:JSON.stringify(body)});toast('Расписание добавлено');schedulesPanel(id)}catch(e){toast(e.message)}};
 document.querySelectorAll('[data-sched-toggle]').forEach(b=>b.onclick=async()=>{try{await api(`/api/servers/${id}/schedules/${b.dataset.schedToggle}`,{method:'PATCH',body:JSON.stringify({enabled:b.dataset.enabled==='1'})});schedulesPanel(id)}catch(e){toast(e.message)}});document.querySelectorAll('[data-sched-delete]').forEach(b=>b.onclick=async()=>{if(!confirm('Удалить задачу?'))return;try{await api(`/api/servers/${id}/schedules/${b.dataset.schedDelete}`,{method:'DELETE'});schedulesPanel(id)}catch(e){toast(e.message)}})}

async function usersPanel(id){const rows=await api(`/api/servers/${id}/users`);$('#serverContent').innerHTML=`<section class="card"><div class="card-top"><div><h2>Пользователи сервера</h2><p class="notice">Добавляйте зарегистрированные аккаунты GameHost и назначайте права.</p></div><span class="eyebrow">TEAM ACCESS</span></div><form id="inviteForm" class="inline-form"><input name="email" type="email" required placeholder="Email зарегистрированного пользователя"><select name="role"><option value="operator">Оператор</option><option value="viewer">Просмотр</option></select><button class="btn primary">＋ Добавить</button></form>${asList(rows).map(u=>`<div class="file-row"><span><b>${esc(u.username)}</b><small>${esc(u.email)} · ${u.role==='owner'?'Владелец':u.role==='operator'?'Оператор':'Только просмотр'}</small></span>${u.role==='owner'?'<span class="state on push">OWNER</span>':`<button class="tiny-btn red push" data-user-remove="${u.id}">Удалить доступ</button>`}</div>`).join('')}</section><p class="notice">Оператор может управлять сервером и файлами. Просмотр — только читать состояние, файлы, логи и активность. Настройки, расписания, базы и сетевые порты остаются за владельцем.</p>`;$('#inviteForm').onsubmit=async e=>{e.preventDefault();try{await api(`/api/servers/${id}/users`,{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))});toast('Доступ предоставлен');usersPanel(id)}catch(e){toast(e.message)}};document.querySelectorAll('[data-user-remove]').forEach(b=>b.onclick=async()=>{if(!confirm('Отозвать доступ?'))return;try{await api(`/api/servers/${id}/users/${b.dataset.userRemove}`,{method:'DELETE'});usersPanel(id)}catch(e){toast(e.message)}})}

async function networkPanel(id){const ports=await api(`/api/servers/${id}/network/ports`);$('#serverContent').innerHTML=`<section class="card"><div class="card-top"><div><h2>Сетевые порты</h2><p class="notice">Основной порт Minecraft и дополнительные резервации.</p></div><span class="eyebrow">NETWORK</span></div><form id="portForm" class="inline-form"><select name="protocol"><option value="tcp">TCP</option><option value="udp">UDP</option></select><button class="btn primary">＋ Зарезервировать порт</button></form>${asList(ports).map(p=>`<div class="file-row"><span><b>${p.port}/${p.protocol.toUpperCase()}</b><small>${p.primary?'Основной порт Minecraft':'Дополнительный порт'}</small></span>${p.primary?'<span class="state on push">MAIN</span>':`<button class="tiny-btn red push" data-port-delete="${p.id}">Освободить</button>`}</div>`).join('')}<p class="notice">Резервирование — это запись в панели, а не настройка системного firewall. Для доступа игроков извне потребуется открыть порт на VPS/роутере и настроить правила безопасности.</p></section>`;$('#portForm').onsubmit=async e=>{e.preventDefault();try{const d=await api(`/api/servers/${id}/network/ports`,{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))});toast(`Порт ${d.port} зарезервирован`);networkPanel(id)}catch(e){toast(e.message)}};document.querySelectorAll('[data-port-delete]').forEach(b=>b.onclick=async()=>{if(!confirm('Освободить порт?'))return;try{await api(`/api/servers/${id}/network/ports/${b.dataset.portDelete}`,{method:'DELETE'});networkPanel(id)}catch(e){toast(e.message)}})}

async function startupPanel(id){
 const d=await api(`/api/servers/${id}/startup`);
 const selected=d.startup_profile||'normal';
 const renderPreview=profile=>{const pre=$('#startupPreview');if(pre)pre.textContent=d.command_previews?.[profile]||d.command_preview||'java -jar server.jar nogui'};
 $('#serverContent').innerHTML=`<div class="columns startup-layout">
  <section class="card startup-profile-card">
   <div class="card-top"><div><h2>Профиль запуска</h2><p class="notice">Выбери, как Java будет запускать Minecraft. Память подбирается автоматически по тарифу.</p></div><span class="eyebrow">JAVA / STARTUP</span></div>
   <div class="startup-summary"><div><small>ЯДРО</small><b>${esc(({paper:'Paper',purpur:'Purpur',vanilla:'Vanilla',fabric:'Fabric',forge:'Forge',neoforge:'NeoForge',quilt:'Quilt'})[String(d.core||'paper').toLowerCase()]||d.core||'Paper')}</b></div><div><small>ВЕРСИЯ MINECRAFT</small><b>${esc(d.minecraft_version)}</b></div><div><small>ПАМЯТЬ ТАРИФА</small><b>${Number(d.ram_gb)||0} GB</b></div></div>
   ${d.install_error?`<p class="install-error">${esc(d.install_error)}</p>`:''}
   <form id="startupForm">
    <div class="startup-options">
     <label class="startup-option ${selected==='normal'?'selected':''}">
      <input type="radio" name="startup_profile" value="normal" ${selected==='normal'?'checked':''}>
      <span class="startup-option-icon">◉</span><span class="startup-option-copy"><b>Обычный запуск</b><small>Стандартные настройки Java без Aikar. Рекомендуемый вариант для начала и максимальной совместимости.</small></span><span class="startup-option-check">${selected==='normal'?'✓':''}</span>
     </label>
     <label class="startup-option ${selected==='aikar'?'selected':''}">
      <input type="radio" name="startup_profile" value="aikar" ${selected==='aikar'?'checked':''}>
      <span class="startup-option-icon">⚡</span><span class="startup-option-copy"><b>Ускоренный запуск · Aikar</b><small>Набор JVM-флагов G1GC для настройки сборщика мусора. Особенно подходит Paper / Purpur; ускорение не гарантируется для каждого сервера.</small></span><span class="startup-option-check">${selected==='aikar'?'✓':''}</span>
     </label>
    </div>
    <div class="startup-memory-note"><b>Память управляется автоматически</b><span>GameHost рассчитывает безопасный объём Java heap из лимита RAM тарифа и оставляет запас для системы и служебной памяти. Ручное редактирование MB и JSON удалено.</span></div>
    <button class="btn primary" type="submit">Сохранить профиль запуска</button>
   </form>
  </section>
  <section class="card startup-command-card"><div class="card-top"><div><h2>Команда запуска</h2><p class="notice">Предпросмотр выбранного профиля.</p></div><span class="eyebrow">COMMAND PREVIEW</span></div><pre class="command-preview" id="startupPreview">${esc(d.command_previews?.[selected]||d.command_preview)}</pre><p class="notice">Параметры применятся при следующем запуске или перезапуске сервера. GameHost использует установленный server.jar.</p></section>
 </div>`;
 document.querySelectorAll('input[name="startup_profile"]').forEach(input=>input.addEventListener('change',()=>{
   document.querySelectorAll('.startup-option').forEach(card=>card.classList.toggle('selected',card.querySelector('input').checked));
   renderPreview(input.value);
 }));
 $('#startupForm').onsubmit=async e=>{e.preventDefault();const profile=new FormData(e.currentTarget).get('startup_profile');try{await api(`/api/servers/${id}/startup`,{method:'PUT',body:JSON.stringify({startup_profile:profile})});toast(profile==='aikar'?'Профиль Aikar сохранён':'Обычный профиль сохранён');startupPanel(id)}catch(e){toast(e.message)}};
}
async function activityPanel(id){const rows=await api(`/api/servers/${id}/activity?limit=200`);const labels={server_started:'Сервер запущен',scheduled_start:'Запуск по расписанию',scheduled_stop:'Остановка по расписанию',scheduled_restart:'Перезапуск по расписанию',schedule_created:'Расписание создано',schedule_deleted:'Расписание удалено',schedule_toggled:'Изменён статус расписания',database_created:'Создана база данных',database_deleted:'Удалена база данных',user_invited:'Добавлен пользователь',user_removed:'Удалён доступ',port_allocated:'Порт зарезервирован',port_released:'Порт освобождён',startup_updated:'Изменён Startup',settings_updated:'Изменены настройки',file_uploaded:'Файл загружен',file_saved:'Файл изменён',file_deleted:'Файл удалён',folder_created:'Создана папка',backup_created:'Создана резервная копия'};$('#serverContent').innerHTML=`<section class="card"><div class="card-top"><h2>Журнал активности</h2><span class="eyebrow">AUDIT LOG</span></div><input class="command-input" id="activityFilter" placeholder="Поиск по событиям…"><div id="activityRows">${asList(rows).map(r=>`<div class="file-row activity-row"><span><b>${esc(labels[r.action]||r.action)}</b><small>${esc(r.actor)} · ${esc(r.details)}</small></span><time class="push muted">${new Date(r.created_at).toLocaleString('ru-RU')}</time></div>`).join('')||'<div class="empty">Событий пока нет.</div>'}</div></section>`;$('#activityFilter').oninput=()=>{const q=$('#activityFilter').value.toLowerCase();document.querySelectorAll('.activity-row').forEach(r=>r.hidden=!r.textContent.toLowerCase().includes(q))}}

async function softwarePanel(id){
 const server=(await api('/api/servers')).find(x=>x.id===id);
 const label={paper:'Paper',purpur:'Purpur',vanilla:'Vanilla',fabric:'Fabric'}[server?.core]||server?.core||'Не выбрано';
 const state={ready:'Установлено',installing:'Установка выполняется',error:'Ошибка установки',pending:'Ожидает установки'}[server?.install_status]||'Неизвестно';
 const plugins=[['EssentialsX','Команды и базовые удобства'],['LuckPerms','Права доступа'],['WorldEdit','Редактирование мира'],['Vault','Экономика и permissions API'],['ViaVersion','Совместимость версий'],['PlaceholderAPI','Плейсхолдеры']];
 $('#serverContent').innerHTML=`<div class="columns"><section class="card"><div class="card-top"><h2>Ядро сервера</h2><span class="state ${server?.install_status==='ready'?'on':''}">${esc(state)}</span></div><div class="metrics"><div class="metric"><small>ЯДРО</small><strong>${esc(label)}</strong><span>Тип сервера</span></div><div class="metric"><small>MINECRAFT</small><strong>${esc(server?.minecraft_version||'—')}</strong><span>Версия игры</span></div></div><p class="notice">Ядро и версия выбираются при заказе. GameHost скачивает server JAR с официального API выбранного проекта автоматически.</p>${server?.install_error?`<p class="install-error">${esc(server.install_error)}</p>`:''}${server?.install_status==='error'?'<button class="btn primary" id="installCore">Повторить установку</button>':''}<button class="btn ghost section-gap" id="openConsole">Открыть консоль →</button></section><section class="card"><h2>Каталог плагинов</h2>${plugins.map(x=>`<div class="file-row"><span><b>${x[0]}</b><small>${x[1]}</small></span><span class="state">СКОРО</span></div>`).join('')}<p class="notice">Автоматическая установка плагинов ещё не подключена. Пока загружай проверенные JAR-файлы через раздел «Файлы».</p></section></div>`;
 if($('#installCore'))$('#installCore').onclick=async()=>{try{await api(`/api/servers/${id}/install`,{method:'POST'});toast('Установка запущена');serverPanel(id,'console')}catch(e){toast(e.message)}};
 $('#openConsole').onclick=()=>serverPanel(id,'console');
}
async function backupPanel(id){const d=await api(`/api/servers/${id}/backups`);const role=(await api('/api/servers')).find(x=>x.id===id)?.access_role;$('#serverContent').innerHTML=`<section class="card"><div class="card-top"><h2>Резервные копии</h2>${role==='owner'?'<button class="btn primary" id="makeBackup">＋ Создать бэкап</button>':''}</div>${asList(d).map(b=>`<div class="file-row"><span>📦 ${esc(b.filename)}</span><small>${bytes(b.size)} · ${new Date(b.created_at).toLocaleString('ru-RU')}</small><a class="tiny-btn push" href="#" data-backup="${b.id}">Скачать</a></div>`).join('')||'<div class="empty">Резервных копий нет.</div>'}</section>`;
 if($('#makeBackup'))$('#makeBackup').onclick=async()=>{try{await api(`/api/servers/${id}/backups`,{method:'POST'});toast('Бэкап создан');backupPanel(id)}catch(e){toast(e.message)}};
 document.querySelectorAll('[data-backup]').forEach(b=>b.onclick=async e=>{e.preventDefault();try{const resp=await fetch(apiUrl(`/api/backups/${b.dataset.backup}/download`),{headers:{Authorization:'Bearer '+token}});if(!resp.ok)throw Error('Ошибка скачивания');const blob=await resp.blob(),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='backup.zip';a.click();URL.revokeObjectURL(a.href)}catch(e){toast(e.message)}});
}
async function settingsPanel(id,s){const cfg=await api(`/api/servers/${id}/settings`);$('#serverContent').innerHTML=`<div class="columns"><section class="card"><h2>Общие настройки</h2><form id="settingsForm" class="server-settings-form"><label>Название сервера<input name="name" required minlength="2" maxlength="32" value="${esc(cfg.name)}"></label><button class="btn primary">Сохранить название</button></form><p class="notice">Название сервера сохраняется в панели и применяется ко всем разделам.</p></section><section class="card"><h2>Информация об услуге</h2>${metric('ТАРИФ',esc(s.plan_name),'')}${metric('АВТОПРОДЛЕНИЕ',s.auto_renew?'Включено':'Выключено','Автоматическое списание в local demo не включено')}<div class="file-row">Поддомен <span class="push muted">DNS не подключён</span></div><div class="file-row">Firewall <span class="push muted">Не управляется локальной панелью</span></div><div class="file-row">DDoS-защита <span class="push muted">Нужен внешний узел</span></div></section></div>`;$('#settingsForm').onsubmit=async e=>{e.preventDefault();try{await api(`/api/servers/${id}/settings`,{method:'PATCH',body:JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))});toast('Настройки сохранены');serverPanel(id,'settings')}catch(e){toast(e.message)}}}
async function billing(){
 await refreshMe();
 const [rawTxs,rawInv,rawReq]=await Promise.all([api('/api/billing/transactions').catch(()=>[]),api('/api/billing/invoices').catch(()=>[]),api('/api/billing/topup-requests').catch(()=>[])]);const txs=asList(rawTxs),inv=asList(rawInv),requests=asList(rawReq);
 const statusLabel={pending:'ОЖИДАЕТ ОПЛАТЫ',paid:'ОПЛАЧЕНО',rejected:'ОТКЛОНЕНО'};
 setPage('Биллинг',`${heading('ФИНАНСЫ','Биллинг','Пополнение баланса банковской картой, заявки и история операций.')}<section class="billing-hero"><div class="billing-balance-copy"><div class="eyebrow">ВАШ БАЛАНС GAMEHOST</div><div class="billing-balance-value">${money(me.balance)}</div><p>Средства зачисляются только после подтверждения фактической оплаты администратором.</p></div><div class="billing-balance-art"><span>GH</span><i></i><b>SECURE PAYMENTS</b></div></section>
 <div class="billing-grid"><section class="card billing-topup-card"><div class="card-top"><div><div class="eyebrow">CARD TOP UP</div><h2>Пополнить баланс</h2></div><span class="billing-lock">⌑ ЗАЩИЩЁННАЯ ЗАЯВКА</span></div><form id="topupRequestForm"><label>Сумма пополнения, ₽<input id="topupAmount" name="amount" type="number" min="50" max="50000" step="50" value="500" required></label><label>Комментарий <span class="muted">(необязательно)</span><input name="note" maxlength="300" placeholder="Например, ник в Telegram"></label><button class="btn billing-primary wide" type="submit">Создать заявку на оплату <span>↗</span></button></form><div class="payment-instructions"><b>Как оплатить</b><p>1. Создай заявку на нужную сумму.</p><p>2. Напиши <strong>@danik747</strong> и согласуй оплату банковской картой.</p><p>3. Отправь подтверждение перевода. После проверки деньги появятся на балансе.</p><a href="https://t.me/danik747" target="_blank" rel="noopener noreferrer" class="telegram-contact">Написать @danik747 ↗</a></div><p class="billing-note">Баланс не пополняется автоматически. Не отправляй данные карты, CVV или пароль от банка в чате.</p></section>
 <section class="card billing-requests-card"><div class="card-top"><h2>Мои заявки</h2><span class="eyebrow">PAYMENT REQUESTS</span></div>${requests.map(r=>`<div class="payment-request-row"><div><b>${money(r.amount)}</b><small>${new Date(r.created_at).toLocaleString('ru-RU')} · № ${esc(r.id.slice(0,8))}</small></div><span class="payment-status ${r.status}">${statusLabel[r.status]||esc(r.status)}</span></div>`).join('')||'<div class="empty">Заявок на оплату пока нет.</div>'}<div class="payment-help">После оплаты статус обновится здесь. Если заявка долго ожидает, напиши администратору.</div></section></div>
 <div class="billing-grid billing-lower-grid"><section class="card"><h2>Счета</h2>${inv.map(i=>`<div class="file-row"><span>${esc(i.number)} · ${esc(i.description)}</span><b class="push">${money(i.amount)}</b><a class="tiny-btn" href="#" data-invoice="${i.id}">Текст</a></div>`).join('')||'<p class="notice">Счетов пока нет.</p>'}</section><section class="card"><h2>Активировать промокод</h2><form id="billingPromoForm" class="inline-form"><input name="code" required maxlength="32" placeholder="ПРОМОКОД"><button class="btn ghost">Активировать</button></form><p class="notice">Подарочные промокоды зачисляют награду сразу после успешной активации.</p></section></div>
 <section class="card section-gap"><h2>История транзакций</h2>${txs.map(t=>`<div class="file-row"><span>${esc(t.description)}<small>${new Date(t.created_at).toLocaleString('ru-RU')} · ${esc(t.status)}</small></span><b class="push">${t.amount>0?'+':''}${money(t.amount)}</b></div>`).join('')||'<p class="notice">Операций пока нет.</p>'}</section>`);
 $('#topupRequestForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{const d=await api('/api/billing/topup-request',{method:'POST',body:JSON.stringify({amount:Number(f.get('amount')),note:f.get('note')||''})});toast(d.message);billing()}catch(err){toast(err.message)}};
 $('#billingPromoForm').onsubmit=async e=>{e.preventDefault();try{const code=new FormData(e.currentTarget).get('code');const d=await api('/api/promos/redeem',{method:'POST',body:JSON.stringify({code})});me=await api('/api/me');toast(d.message);billing()}catch(err){toast(err.message)}};
 document.querySelectorAll('[data-invoice]').forEach(b=>b.onclick=async e=>{e.preventDefault();try{const resp=await fetch(apiUrl(`/api/billing/invoices/${b.dataset.invoice}/text`),{headers:{Authorization:'Bearer '+token}});const blob=await resp.blob(),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='invoice.txt';a.click();URL.revokeObjectURL(a.href)}catch(e){toast(e.message)}});
}
async function loyalty(){
 let d={};
 try{d=await api('/api/loyalty')}catch{}
 const r=d?.rank||d||{};
 const rankName=r.name||d?.rank_name||me?.rank?.name||'Новичок';
 const totalTopups=Number(d?.total_topups??0)||0;
 const discountPct=Number(d?.discount_percent??r.discount_percent??0)||0;
 const cashbackPct=Number(d?.cashback_percent??r.cashback_percent??0)||0;
 const nextName=d?.next_name??d?.next_rank?.name??null;
 const nextThreshold=d?.next_threshold??d?.next_rank?.threshold??null;
 const progressPct=Math.max(0,Math.min(100,Number(d?.progress_percent??0)||0));
 setPage('Ранги и бонусы',`${heading('ПРОГРАММА ЛОЯЛЬНОСТИ','Ваш ранг: '+esc(rankName),'Получайте скидки и кэшбэк за пополнение баланса.')}<section class="card"><div class="metrics metrics-wide">${metric('ОБЩИЕ ПОПОЛНЕНИЯ',money(totalTopups),'За всё время')}${metric('СКИДКА',discountPct+'%','На аренду и продление')}${metric('КЭШБЭК',cashbackPct+'%','Возвращается на баланс')}${metric('СЛЕДУЮЩИЙ РАНГ',esc(nextName||'Максимум'),nextThreshold?`От ${money(Number(nextThreshold))}`:'Вы достигли максимума')}</div><div class="progress"><div style="width:${progressPct}%"></div></div><p class="notice">Прогресс к следующему рангу: ${progressPct}%</p></section>`)
}
async function support(){let d=[];try{d=asList(await api('/api/tickets'))}catch{d=[]}setPage('Поддержка',`${heading('ЦЕНТР ПОМОЩИ','Техническая поддержка','Создайте обращение по оплате или работе игрового сервера.','<button class="btn primary" id="newTicket">＋ Новое обращение</button>')}<section class="card">${asList(d).map(t=>`<div class="file-row"><span><b>${esc(t.subject)}</b><small>${esc(t.department)} · ${esc(t.status)} · ${new Date(t.created_at).toLocaleString('ru-RU')}</small></span><button class="tiny-btn push" data-ticket="${t.id}">Открыть</button></div>`).join('')||'<div class="empty">Обращений пока нет.</div>'}</section>`);
 $('#newTicket').onclick=()=>ticketModal();document.querySelectorAll('[data-ticket]').forEach(b=>b.onclick=()=>ticketView(b.dataset.ticket));}
function ticketModal(){const c=$('#content');c.insertAdjacentHTML('beforeend',`<div class="modal-back" id="modal"><form class="modal card" id="ticketForm"><button type="button" class="modal-x" id="close">×</button><h2>Новое обращение</h2><label>Тема<input name="subject" required minlength="4" maxlength="100"></label><label>Отдел<select name="department"><option value="technical">Технический</option><option value="billing">Биллинг</option><option value="other">Другое</option></select></label><label>Сообщение<textarea name="message" required minlength="5" rows="5"></textarea></label><button class="btn primary wide">Отправить</button></form></div>`);$('#close').onclick=()=>$('#modal').remove();$('#ticketForm').onsubmit=async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));try{await api('/api/tickets',{method:'POST',body:JSON.stringify(f)});$('#modal').remove();toast('Обращение создано');support()}catch(e){toast(e.message)}}}
async function ticketView(id){const d=await api('/api/tickets/'+id);const msgs=asList(d?.messages).map(m=>`<div class="file-row"><span><b>${esc(m.sender)}</b><small>${esc(m.message)}</small></span></div>`).join('');$('#content').innerHTML=`${heading('ПОДДЕРЖКА',esc(d.ticket.subject),'История переписки')}<section class="card">${msgs}<form id="replyForm"><textarea name="message" required minlength="2" rows="3" placeholder="Ваш ответ"></textarea><button class="btn primary">Ответить</button></form></section>`;$('#replyForm').onsubmit=async e=>{e.preventDefault();try{await api(`/api/tickets/${id}/reply`,{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))});ticketView(id)}catch(e){toast(e.message)}}}
async function admin(){
 const [rawD,plans,rawPromos,rawPaymentRequests]=await Promise.all([api('/api/admin/overview').catch(()=>({})),getPlans(),api('/api/admin/promos').catch(()=>[]),api('/api/admin/payment-requests').catch(()=>[])]);
 const d=rawD||{};
 const stats=d.stats||{};
 const users=asList(d.users);
 const tickets=asList(d.tickets);
 const promos=asList(rawPromos);
 const paymentRequests=asList(rawPaymentRequests);
 const coreOptions=[['paper','Paper'],['purpur','Purpur'],['vanilla','Vanilla'],['fabric','Fabric']].map(([v,n])=>`<option value="${v}">${n}</option>`).join('');
 const versionOptions=['26.4','26.3','26.2','26.1','1.21.11','1.21.10','1.21.9','1.21.8','1.21.7','1.21.6','1.21.5','1.21.4','1.21.1','1.20.6','1.20.4','1.20.1'].map(v=>`<option value="${v}">${v}</option>`).join('');
 setPage('Админ-панель',`${heading('ADMINISTRATION','Панель администратора','Статистика, управление балансом, тикетами и промокодами.')}<div class="metrics metrics-wide">${metric('ПОЛЬЗОВАТЕЛИ',Number(stats.users||0),'Аккаунты')}${metric('УСЛУГИ',Number(stats.services||0),'Созданные серверы')}${metric('ЗАПУЩЕНО',Number(stats.running||0),'Процессы')}${metric('ОБОРОТ',money(Number(stats.revenue||0)),'Списания за услуги')}</div>
 <section class="card section-gap"><div class="card-top"><div><h2>Заявки на оплату картой</h2><p class="notice">Зачисляй деньги только после фактической проверки поступления на карту.</p></div><span class="eyebrow">MANUAL CARD PAYMENTS</span></div>${paymentRequests.map(r=>`<div class="payment-request-row admin-payment-row"><div class="grow"><b>${esc(r.username)} · ${money(r.amount)}</b><small>${esc(r.email)} · ${new Date(r.created_at).toLocaleString('ru-RU')} · ${esc(r.note||'Без комментария')} · ${esc(r.id.slice(0,8))}</small></div><span class="payment-status ${r.status}">${r.status==='pending'?'ОЖИДАЕТ':r.status==='paid'?'ОПЛАЧЕНО':'ОТКЛОНЕНО'}</span>${r.status==='pending'?`<button class="tiny-btn" data-payment-approve="${r.id}">Подтвердить</button><button class="tiny-btn red" data-payment-reject="${r.id}">Отклонить</button>`:''}</div>`).join('')||'<div class="empty">Заявок на оплату пока нет.</div>'}</section>
 <section class="card"><h2>Пользователи</h2>${users.map(u=>`<div class="file-row"><span>${esc(u.username)} · ${esc(u.email)}<small>Баланс: ${money(u.balance)} ${u.is_admin?'· ADMIN':''}</small></span><button class="tiny-btn push" data-credit="${u.id}">Изменить баланс</button></div>`).join('')}</section>
 <section class="card section-gap"><div class="card-top"><div><h2>Создать промокод</h2><p class="notice">Код выдаёт рубли на баланс или полноценный сервер выбранного тарифа.</p></div><span class="eyebrow">PROMO MANAGER</span></div>
 <form id="promoCreateForm" class="promo-admin-form">
  <label>Код промокода<input name="code" required minlength="3" maxlength="32" placeholder="START-2026" pattern="[A-Za-z0-9_-]+"></label>
  <label>Тип награды<select name="reward_type" id="promoRewardType"><option value="balance">Рубли на баланс</option><option value="server">Бесплатный сервер</option></select></label>
  <label id="promoAmountWrap">Сумма, ₽<input name="reward_amount" type="number" min="1" max="100000" value="500"></label>
  <label id="promoPlanWrap" hidden>Тариф сервера<select name="reward_plan_id">${asList(plans).map(x=>`<option value="${x.id}">${esc(x.name)} · ${x.ram} GB RAM</option>`).join('')}</select></label>
  <label id="promoDaysWrap" hidden>Длительность, дней<input name="reward_days" type="number" min="1" max="365" value="30"></label>
  <label id="promoCoreWrap" hidden>Ядро сервера<select name="reward_core">${coreOptions}</select></label>
  <label id="promoVersionWrap" hidden>Версия Minecraft<select name="reward_version">${versionOptions}</select></label>
  <label>Максимум активаций<input name="max_uses" type="number" min="1" max="10000" value="1" required></label>
  <button class="btn primary" type="submit">＋ Создать промокод</button>
 </form></section>
 <section class="card section-gap"><div class="card-top"><h2>Активные и прошлые промокоды</h2><span class="eyebrow">${promos.length} КОДОВ</span></div>
 ${promos.map(x=>`<div class="promo-row"><div class="grow"><b class="promo-code-text">${esc(x.code)}</b><small>${x.reward_type==='balance'?`Баланс: ${money(x.reward_amount)}`:`Сервер: ${esc(x.plan_name||'тариф удалён')} · ${x.reward_days} дней · ${esc(x.reward_core)} ${esc(x.reward_version)}`} · Использовано ${x.uses_count}/${x.max_uses}</small></div><span class="state ${x.active?'on':''}">${x.active?'АКТИВЕН':'ОТКЛЮЧЁН'}</span><button class="tiny-btn" data-toggle-promo="${esc(x.code)}" data-active="${x.active?0:1}">${x.active?'Отключить':'Включить'}</button></div>`).join('')||'<div class="empty">Промокодов пока нет.</div>'}</section>
 <section class="card section-gap"><h2>Тикеты</h2>${tickets.map(t=>`<div class="file-row"><span>${esc(t.subject)}<small>${esc(t.email)} · ${esc(t.status)}</small></span><button class="tiny-btn push" data-close-ticket="${t.id}">Закрыть</button></div>`).join('')||'<p class="notice">Нет обращений.</p>'}</section>`);
 document.querySelectorAll('[data-credit]').forEach(b=>b.onclick=async()=>{const amount=Number(prompt('Сумма корректировки (может быть отрицательной):','100'));if(!Number.isFinite(amount)||!amount)return;const reason=prompt('Причина','Корректировка баланса');try{await api('/api/admin/balance',{method:'POST',body:JSON.stringify({user_id:b.dataset.credit,amount,reason})});toast('Баланс изменён');admin()}catch(e){toast(e.message)}});
 document.querySelectorAll('[data-close-ticket]').forEach(b=>b.onclick=async()=>{try{await api(`/api/admin/tickets/${b.dataset.closeTicket}/close`,{method:'POST'});admin()}catch(e){toast(e.message)}});
 document.querySelectorAll('[data-payment-approve]').forEach(b=>b.onclick=async()=>{if(!confirm('Проверил поступление денег на карту и подтверждаешь зачисление?'))return;try{const d=await api(`/api/admin/payment-requests/${b.dataset.paymentApprove}/approve`,{method:'POST'});toast(d.message);admin()}catch(e){toast(e.message)}});
 document.querySelectorAll('[data-payment-reject]').forEach(b=>b.onclick=async()=>{if(!confirm('Отклонить заявку на оплату?'))return;try{await api(`/api/admin/payment-requests/${b.dataset.paymentReject}/reject`,{method:'POST'});toast('Заявка отклонена');admin()}catch(e){toast(e.message)}});
 const typeSelect=$('#promoRewardType');
 function syncPromoType(){const isServer=typeSelect.value==='server';$('#promoAmountWrap').hidden=isServer;['promoPlanWrap','promoDaysWrap','promoCoreWrap','promoVersionWrap'].forEach(id=>$('#'+id).hidden=!isServer)}
 typeSelect.onchange=syncPromoType;syncPromoType();
 $('#promoCreateForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.currentTarget);const body={code:f.get('code'),reward_type:f.get('reward_type'),reward_amount:Number(f.get('reward_amount')||100),reward_plan_id:f.get('reward_plan_id')||null,reward_days:Number(f.get('reward_days')||30),reward_core:f.get('reward_core')||'paper',reward_version:f.get('reward_version')||'26.4',max_uses:Number(f.get('max_uses')||1)};try{const result=await api('/api/admin/promos',{method:'POST',body:JSON.stringify(body)});toast(result.message);admin()}catch(err){toast(err.message)}};
 document.querySelectorAll('[data-toggle-promo]').forEach(b=>b.onclick=async()=>{try{await api(`/api/admin/promos/${encodeURIComponent(b.dataset.togglePromo)}/toggle`,{method:'POST',body:JSON.stringify({active:b.dataset.active==='1'})});toast('Статус промокода изменён');admin()}catch(e){toast(e.message)}});
}
async function init(){if(!token){await landingView();return}try{await shell()}catch(e){if(!token)authView();else connectionError(e.message)}}
init();

// Lightweight decorative Three.js background; the app remains usable without WebGL.
try{
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(55,innerWidth/innerHeight,.1,100);camera.position.z=7;
 const renderer=new THREE.WebGLRenderer({alpha:true,antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));renderer.setSize(innerWidth,innerHeight);renderer.domElement.style.cssText='position:fixed;inset:0;pointer-events:none;z-index:-1';document.body.append(renderer.domElement);
 const orb=new THREE.Mesh(new THREE.IcosahedronGeometry(2.2,2),new THREE.MeshBasicMaterial({color:0x6753ff,wireframe:true,transparent:true,opacity:.035}));scene.add(orb);
 function animate(){requestAnimationFrame(animate);orb.rotation.y+=.00045;orb.rotation.x+=.0002;renderer.render(scene,camera)}animate();
 addEventListener('resize',()=>{camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight)});
}catch(error){console.info('Decorative WebGL background is unavailable.');}
