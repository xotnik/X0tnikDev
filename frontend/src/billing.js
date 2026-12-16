
import './style.css';
const app=document.querySelector('#app');
app.innerHTML=`
<div class="shell">
<header class="topbar"><a class="brand" href="/" style="text-decoration:none;color:inherit"><div class="logo">⌁</div> gamehost<span style="color:#63dfc0">.</span></a><div class="local-pill"><span class="dot"></span> BILLING</div></header>
<section class="hero"><div><div class="eyebrow">ACCOUNT / BILLING</div><h1>Биллинг и услуги.</h1><p>Тарифы, баланс, заказы и поддержка в одном месте.</p></div><div class="server-tag"><a href="/" style="color:inherit">← К панели сервера</a></div></section>
<div class="grid">
<main>
<section class="card"><div class="eyebrow">ВАШ БАЛАНС</div><div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:12px 0 18px"><strong style="font:700 34px 'DM Mono',monospace" id="balance">— ₽</strong><div class="actions"><input class="command-input" style="width:110px" id="topup" type="number" min="50" max="10000" value="500"><button class="btn primary" id="add">ПОПОЛНЕНИЕ НЕДОСТУПНО</button></div></div><p class="notice">Пополнение станет доступно после подключения платёжного провайдера и проверки webhook.</p></section>
<section class="card" style="margin-top:18px"><h2>Тарифы игровых серверов</h2><div id="plans" class="metrics" style="grid-template-columns:repeat(3,1fr)"></div></section>
<section class="card" style="margin-top:18px"><h2>История заказов</h2><div id="orders" class="notice">Загрузка…</div></section>
</main>
<aside class="side-stack">
<section class="card"><h2>Поддержка</h2><div class="field"><label>ТЕМА ОБРАЩЕНИЯ</label><input class="command-input" id="subject" maxlength="100" placeholder="Например, проблема с сервером"></div><div class="field"><label>СООБЩЕНИЕ</label><textarea class="command-input" id="message" rows="5" maxlength="2000" placeholder="Опишите проблему…"></textarea></div><button class="btn primary" id="ticket">СОЗДАТЬ ТИКЕТ</button><div id="tickets" class="notice"></div></section>
<section class="card"><h2>Состояние биллинга</h2><div class="file-row"><div class="file-icon">₽</div><div>Баланс аккаунта<small>Значение из API</small></div></div><div class="file-row"><div class="file-icon">▤</div><div>Заказы и тарифы<small>Заказы из API</small></div></div><div class="file-row"><div class="file-icon">?</div><div>Тикеты поддержки<small>Создание обращений</small></div></div></section>
</aside></div>
<footer class="notice" style="text-align:center;margin-top:24px">GAMEHOST BILLING · Платёжный провайдер не подключён</footer></div>`;
function toast(t){const e=document.createElement('div');e.className='toast';e.textContent=t;document.body.append(e);setTimeout(()=>e.remove(),3500)}
async function api(url,opts={}){const r=await fetch(url,{headers:{'Content-Type':'application/json'},...opts});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.detail||'Ошибка');return d}
function rub(n){return new Intl.NumberFormat('ru-RU').format(n)+' ₽'}
async function load(){try{const d=await api('/api/billing/overview');document.querySelector('#balance').textContent=rub(d.balance);
document.querySelector('#plans').innerHTML=d.plans.map(p=>`<div class="metric"><small>${p.name.toUpperCase()}</small><strong>${rub(p.price)}<span style="font-size:10px;color:#8294aa"> / мес.</span></strong><p style="font-size:10px;color:#8b9ab0;line-height:1.5">${p.ram_gb} GB RAM · ${p.cpu} vCPU · ${p.disk_gb} GB SSD</p><button class="btn ghost buy" data-plan="${p.id}">ЗАКАЗАТЬ</button></div>`).join('');
document.querySelector('#orders').innerHTML=d.orders.length?d.orders.map(o=>`<div class="file-row"><div class="file-icon">✓</div><div>#${o.id} · ${o.plan_name}<small>${rub(o.amount)} · ${o.status} · ${new Date(o.created_at).toLocaleString('ru-RU')}</small></div></div>`).join(''):'Пока заказов нет.';
document.querySelector('#tickets').innerHTML=d.tickets.length?'<h2 style="margin-top:18px">Ваши обращения</h2>'+d.tickets.map(t=>`<div class="file-row"><div class="file-icon">?</div><div>${t.subject}<small>#${t.id} · ${t.status}</small></div></div>`).join(''):'';
document.querySelectorAll('.buy').forEach(b=>b.addEventListener('click',async()=>{try{const x=await api('/api/billing/order',{method:'POST',body:JSON.stringify({plan_id:b.dataset.plan})});toast('Заказ создан: '+x.order_id);load()}catch(e){toast(e.message)}}));
}catch(e){toast(e.message)}}
document.querySelector('#add').disabled=true;
document.querySelector('#add').title='Платёжный провайдер не подключён';
document.querySelector('#ticket').addEventListener('click',async()=>{try{const subject=document.querySelector('#subject').value.trim(),message=document.querySelector('#message').value.trim();await api('/api/billing/tickets',{method:'POST',body:JSON.stringify({subject,message})});document.querySelector('#subject').value='';document.querySelector('#message').value='';toast('Тикет создан');load()}catch(e){toast(e.message)}});
load();
