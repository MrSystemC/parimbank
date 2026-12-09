import { ticketDisplayNumber } from './ticket-number.mjs';

(() => {
  'use strict';
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const root = document.getElementById('app');
  const state = { token: '', data: null, page: 'home', modal: null, quantity: 1, selectedEvent: null, pendingIntent: null, pendingRequestId: '', busy: false, coinAmount: 1000 };
  const imageUrls = new Set();
  const icons = {
    home:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
    drops:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/></svg>',
    ticket:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 5h16v4a3 3 0 0 0 0 6v4H4v-4a3 3 0 0 0 0-6z"/><path d="M12 7v2m0 2v2m0 2v2"/></svg>',
    wallet:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4H20v16H5a2 2 0 0 1-2-2V6.5z"/><path d="M3 8h14a3 3 0 0 1 3 3v1h-5a2 2 0 0 0 0 4h5"/><circle cx="15" cy="14" r=".6" fill="currentColor"/></svg>',
    user:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
    bell:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg>',
    gift:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="9" width="18" height="12" rx="2"/><path d="M12 9v12M2 9h20V5H2z"/><path d="M12 5c-5 0-6-4-3-4 2 0 3 4 3 4zm0 0c5 0 6-4 3-4-2 0-3 4-3 4z"/></svg>',
    trophy:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 21h8m-4-4v4M7 4h10v6a5 5 0 0 1-10 0zM7 7H3v2a4 4 0 0 0 4 4m10-6h4v2a4 4 0 0 1-4 4"/></svg>',
    arrow:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>',
    spark:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m12 2 1.9 7.1L21 12l-7.1 1.9L12 21l-1.9-7.1L3 12l7.1-2.9z"/></svg>'
  };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const num = value => new Intl.NumberFormat('ru-RU').format(Number(value) || 0);
  const date = value => { const d = new Date(value); return Number.isFinite(d.getTime()) ? d.toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Yekaterinburg'}) : '—'; };
  const tickets = () => (state.data?.events || []).reduce((sum,event) => sum + (Array.isArray(event.myTickets) ? event.myTickets.length : 0),0);
  const activeDrops = () => (state.data?.events || []).filter(event => !event.archived && ['active','scheduled','paused'].includes(event.status));
  const statusLabel = status => ({active:'НАБОР ОТКРЫТ',scheduled:'СКОРО',paused:'ПАУЗА',completed:'ЗАВЕРШЁН',cancelled:'ОТМЕНЁН'}[status] || 'СТАТУС УТОЧНЯЕТСЯ');
  const statusClass = status => status === 'completed' ? 'completed' : status === 'paused' || status === 'cancelled' ? 'paused' : '';
  const requestId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2));
  function toast(message) {
    document.querySelector('.toast')?.remove();
    const el = document.createElement('div'); el.className = 'toast'; el.textContent = message; document.body.appendChild(el);
    setTimeout(() => el.remove(), 2800);
  }
  async function api(path, options = {}) {
    const headers = {'Content-Type':'application/json', ...(options.headers || {})};
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    const response = await fetch('/api/miniapp/' + path, {method:options.method || 'GET',headers,body:options.body ? JSON.stringify(options.body) : undefined,cache:'no-store'});
    let result = {}; try { result = await response.json(); } catch {}
    if (!response.ok) throw new Error(result.error || 'Не удалось выполнить запрос.');
    return result;
  }
  function loading() {
    root.innerHTML = '<div class="loading-screen"><div class="brand-mark"><span></span><span></span><span></span></div><div class="loading-brand">Пар\'<b>ИМБА</b>\'нк</div><div class="loading-line"><i></i></div><p>VAPE COMMUNITY / LOCAL DROPS</p></div>';
  }
  function errorScreen(title, text, actionLabel, action) {
    root.innerHTML = '<section class="error-screen"><div class="error-mark">'+icons.spark+'</div><h1>'+esc(title)+'</h1><p>'+esc(text)+'</p>'+(actionLabel ? '<button class="primary-btn" id="error-action">'+esc(actionLabel)+'</button>' : '')+'</section>';
    if (action) document.getElementById('error-action')?.addEventListener('click',action);
  }
  function brand() {
    return '<div class="brand"><div class="brand-symbol"><i></i><i></i><i></i></div><div><div class="brand-name">Пар\'<b>ИМБА</b>\'нк</div><div class="brand-sub">VAPE COMMUNITY</div></div></div>';
  }
  function header() {
    const unread = (state.data.notifications || []).filter(item => !item.read).length;
    return '<header class="topbar">'+brand()+'<div class="top-actions"><button class="pill-icon" data-action="notifications" aria-label="Уведомления">'+icons.bell+(unread ? '<span class="count-dot">'+Math.min(unread,99)+'</span>' : '')+'</button><button class="avatar" data-page="profile" aria-label="Профиль" style="width:38px;height:38px;font-size:13px">'+esc((state.data.user.name || 'У').trim().slice(0,1).toUpperCase())+'</button></div></header>';
  }
  function tabs() {
    const items=[['home','Главная',icons.home],['drops','Дропы',icons.drops],['tickets','Билеты',icons.ticket],['results','Итоги',icons.trophy],['balance','Баланс',icons.wallet]];
    return '<nav class="tabbar" aria-label="Основная навигация">'+items.map(([id,label,icon])=>'<button class="tab '+(state.page===id?'active':'')+'" data-page="'+id+'">'+icon+'<span>'+label+'</span></button>').join('')+'</nav>';
  }
  function art(event, extra='') {
    const image = event.imageId ? '<img data-image-id="'+esc(event.imageId)+'" alt="Изображение приза" loading="lazy">' : '';
    return '<div class="drop-art '+extra+'">'+icons.gift+image+'</div>';
  }
  async function loadImages() {
    for (const url of imageUrls) URL.revokeObjectURL(url);
    imageUrls.clear();
    const images=[...document.querySelectorAll('img[data-image-id]')];
    await Promise.all(images.map(async img=>{
      const id=img.dataset.imageId;
      if(!/^[0-9a-f-]{36}$/i.test(id))return;
      try {
        const response=await fetch('/api/miniapp/image/'+encodeURIComponent(id),{headers:{Authorization:'Bearer '+state.token},cache:'force-cache'});
        if(!response.ok)return;
        const url=URL.createObjectURL(await response.blob());
        if(!img.isConnected){URL.revokeObjectURL(url);return;}
        imageUrls.add(url);img.src=url;
      } catch {}
    }));
  }
  function dropCard(event) {
    const remaining=Math.max(0,Number(event.totalTickets)-Number(event.soldTickets));
    const pct=event.totalTickets ? Math.min(100,Math.round(Number(event.soldTickets)/Number(event.totalTickets)*100)) : 0;
    return '<button class="drop-card" data-event="'+esc(event.id)+'">'+art(event)+'<div class="drop-info"><span class="drop-tag"><i class="live-dot"></i>'+statusLabel(event.status)+'</span><h3>'+esc(event.title)+'</h3><p>'+esc(event.prizeName || event.prizeType || 'Приз')+' · '+esc([event.city,event.region].filter(Boolean).join(', '))+'</p><div class="drop-meta"><span>Свободно: '+num(remaining)+'</span><strong>'+num(event.ticketPrice)+' монет</strong></div><div class="progress"><i style="width:'+pct+'%"></i></div></div></button>';
  }
  function homePage() {
    const user=state.data.user, events=activeDrops().filter(event=>event.status==='active').slice(0,3);
    return header()+'<section class="heading"><div class="eyebrow">ПАР\'ИМБА\'НК / КЛУБНЫЕ РОЗЫГРЫШИ</div><h1>Твой город.<br>Твоё комьюнити<span style="color:var(--lime)">.</span></h1><p>Общий вайб, локальные дропы и призы для твоего сетапа.</p></section>'+
      '<section class="hero"><div class="hero-glow"></div><div class="hero-copy"><div class="hero-kicker"><i class="live-dot"></i>VAPE COMMUNITY / LOCAL DROPS</div><h2>На своей<span>волне.</span></h2><p>Место, где vape-комьюнити собирается вместе. Выбирай дроп, забирай билеты, следи за результатом.</p><div class="inline-actions"><button class="primary-btn" data-page="drops">Смотреть дропы '+icons.arrow+'</button></div><div class="hero-foot">БЕСПЛАТНЫЕ ИГРОВЫЕ МОНЕТЫ · ЛОКАЛЬНОЕ СООБЩЕСТВО</div></div></section>'+
      '<div class="stat-grid"><div class="stat-card"><div class="stat-label">'+icons.wallet+' Игровой баланс</div><div class="stat-value">'+num(user.balance)+'</div><div class="stat-foot">монет на аккаунте</div></div><div class="stat-card"><div class="stat-label">'+icons.ticket+' Мои билеты</div><div class="stat-value">'+num(tickets())+'</div><div class="stat-foot">в общей системе сайта</div></div></div>'+
      '<div class="section-head"><h2>Дропы на твоей частоте</h2><button data-page="drops">Все розыгрыши →</button></div>'+
      (events.length ? '<div class="drop-list">'+events.map(dropCard).join('')+'</div>' : '<div class="empty"><strong>Пока без новых дропов</strong>Загляни позже — новые розыгрыши появятся здесь.</div>');
  }
  function dropsPage() {
    const events=activeDrops();
    return header()+'<section class="page-title"><div class="eyebrow">VAPE COMMUNITY / LOCAL DROPS</div><h1>Розыгрыши</h1><p>Выбирай свой дроп, знакомься с условиями и участвуй за игровые монеты.</p></section>'+
      (events.length ? '<div class="drop-list">'+events.map(dropCard).join('')+'</div>' : '<div class="empty"><strong>Сейчас нет доступных розыгрышей</strong>Новые дропы появятся здесь после публикации на сайте.</div>')+
      '<p class="fineprint">Доступность участия определяется условиями конкретного розыгрыша, настройками проекта и правилами региона.</p>';
  }
  function ticketsPage() {
    const items=(state.data.events || []).flatMap(event=>(Array.isArray(event.myTickets) ? event.myTickets : []).map(ticket=>({event,ticketNumber:ticketDisplayNumber(ticket)})));
    return header()+'<section class="page-title"><div class="eyebrow">ТВОЯ ИСТОРИЯ УЧАСТИЯ</div><h1>Мои билеты</h1><p>Все билеты из твоего аккаунта — на сайте и в Telegram они одинаковые.</p></section>'+
      (items.length ? '<div class="stack">'+items.map(item=>'<article class="list-card"><div class="ticket-row"><div class="ticket-icon">'+icons.ticket+'</div><div style="min-width:0"><h3>'+esc(item.event.title)+'</h3><p>'+esc(item.event.prizeName || item.event.prizeType || 'Розыгрыш')+'<br>'+statusLabel(item.event.status)+'</p></div><div class="ticket-number">№ '+esc(item.ticketNumber)+'</div></div></article>').join('')+'</div>' : '<div class="empty"><strong>Пока нет билетов</strong>Выбери интересный дроп и получи первые билеты.</div>')+
      '<div class="inline-actions"><button class="primary-btn" data-page="drops">Смотреть дропы '+icons.arrow+'</button></div>';
  }
  function balancePage() {
    const transactions=state.data.transactions || [];
    return header()+'<section class="page-title"><div class="eyebrow">ТВОИ ИГРОВЫЕ МОНЕТЫ</div><h1>Мой баланс</h1><p>История начислений и участия синхронизирована с основным сайтом.</p></section>'+
      '<section class="balance-hero"><div class="label">Доступный игровой баланс</div><div class="balance-amount">'+num(state.data.user.balance)+' <small>монет</small></div><div class="balance-caption">Единый баланс Пар\'ИМБА\'нК · Vape Community</div><div class="inline-actions"><button class="primary-btn" data-action="request-coins">Запросить монеты '+icons.arrow+'</button></div></section>'+
      '<div class="section-head"><h2>Последние операции</h2><button data-action="refresh">Обновить</button></div>'+
      (transactions.length ? transactions.slice(0,30).map(item=>'<article class="list-card"><div class="list-row"><div><strong>'+esc(item.label)+'</strong><small>'+date(item.createdAt)+'</small></div><div class="'+(Number(item.amount)>=0?'amount-positive':'amount-negative')+'">'+(Number(item.amount)>0?'+':'')+num(item.amount)+'</div></div></article>').join('') : '<div class="empty"><strong>Операций пока нет</strong>Здесь появится история движения игровых монет.</div>')+
      '<p class="fineprint">Игровые монеты не являются денежными средствами: их покупка, вывод и перевод между пользователями не предусмотрены.</p>';
  }
  function resultsPage() {
    const events=(state.data.events || []).filter(event=>!event.archived && event.status==='completed');
    return header()+'<section class="page-title"><div class="eyebrow">ИТОГИ ДРОПОВ</div><h1>Результаты</h1><p>Завершённые розыгрыши и опубликованные результаты.</p></section>'+
      (events.length ? events.map(event=>'<article class="list-card"><div class="list-row"><div><span class="status-chip completed">ЗАВЕРШЁН</span><h3 style="font-size:13px;margin:10px 0 5px">'+esc(event.title)+'</h3><small class="muted">'+esc(event.prizeName || event.prizeType || 'Приз')+'</small></div>'+icons.trophy+'</div><div class="modal-total"><span>Победивший билет</span><strong>'+(event.winnerTicket == null ? '—' : '№ '+esc(event.winnerTicket))+'</strong></div><div class="muted" style="font-size:10px">'+(event.winnerUserId===state.data.user.id ? 'Это твой выигрыш. Напиши администрации через сайт.' : 'Победитель: '+esc(event.winnerName || 'Участник'))+'</div><p class="fineprint">'+date(event.drawnAt)+'</p></article>').join('') : '<div class="empty"><strong>Результатов пока нет</strong>После завершения розыгрыша итоги появятся здесь.</div>');
  }
  function profilePage() {
    const user=state.data.user, notices=state.data.notifications || [];
    return header()+'<section class="page-title"><div class="eyebrow">ТВОЙ АККАУНТ</div><h1>Профиль</h1><p>Информация о твоём кабинете и уведомления сообщества.</p></section>'+
      '<section class="profile-card"><div class="avatar">'+esc((user.name || 'У').trim().slice(0,1).toUpperCase())+'</div><div><strong>'+esc(user.name)+'</strong><small>Участник Vape Community</small></div></section>'+
      '<div class="section-head"><h2>Уведомления</h2><button data-action="refresh">Обновить</button></div>'+
      (notices.length ? notices.slice(0,30).map(item=>'<article class="notice '+(!item.read?'unread':'')+'"><strong>'+(!item.read?'● ':'')+esc(item.title)+'</strong><p>'+esc(item.message)+'</p><time>'+date(item.createdAt)+'</time></article>').join('') : '<div class="empty"><strong>Пока тихо</strong>Новых уведомлений нет. Будь на своей волне.</div>')+
      '<div class="section-head"><h2>О проекте</h2></div><article class="list-card"><strong style="font-size:12px">Пар\'ИМБА\'нК · VAPE COMMUNITY</strong><p class="fineprint">Твой город. Твоё комьюнити. Дропы, билеты и результаты в одном месте.</p><div class="inline-actions"><button class="secondary-btn" data-action="open-site">Открыть сайт '+icons.arrow+'</button></div></article>';
  }
  function render() {
    if (!state.data) return;
    const page = ({home:homePage,drops:dropsPage,tickets:ticketsPage,balance:balancePage,results:resultsPage,profile:profilePage})[state.page] || homePage;
    root.innerHTML = page() + tabs();
    if (state.modal) renderModal();
    loadImages();
  }
  function renderModal() {
    const event=state.selectedEvent;
    let html='';
    if (state.modal==='event' && event) {
      const remaining=Math.max(0,Number(event.totalTickets)-Number(event.soldTickets));
      const canJoin=event.status==='active' && !event.archived && state.data.user.status==='active' && state.data.settings?.participationEnabled!==false && remaining>0;
      const cost=state.quantity*Number(event.ticketPrice);
      html='<div class="modal-backdrop" data-action="backdrop"><section class="modal" role="dialog" aria-modal="true"><div class="modal-head"><div><h2>'+esc(event.title)+'</h2><p>'+esc(event.prizeName || event.prizeType || 'Розыгрыш')+'</p></div><button class="close-btn" data-action="close">×</button></div>'+art(event,'detail-art')+'<p class="detail-copy">'+esc(event.subtitle || 'Подробности и условия розыгрыша доступны в карточке на сайте.')+'</p><div class="detail-facts"><div class="fact"><small>СТАТУС</small><strong>'+statusLabel(event.status)+'</strong></div><div class="fact"><small>БИЛЕТ</small><strong>'+num(event.ticketPrice)+' монет</strong></div><div class="fact"><small>СВОБОДНО</small><strong>'+num(remaining)+' / '+num(event.totalTickets)+'</strong></div><div class="fact"><small>ТВОИ БИЛЕТЫ</small><strong>'+num((event.myTickets||[]).length)+'</strong></div></div>'+
      (canJoin ? '<div class="quantity-row"><span>Количество билетов</span><div class="stepper"><button data-action="minus">−</button><strong>'+state.quantity+'</strong><button data-action="plus">+</button></div></div><div class="modal-total"><span>Итого к списанию</span><strong>'+num(cost)+' монет</strong></div><button class="primary-btn full" data-action="prepare-buy" '+(state.busy?'disabled':'')+'>Подготовить участие '+icons.arrow+'</button>' : '<div class="empty">'+(event.status==='paused'?'Участие временно приостановлено.':'Получение билетов сейчас недоступно.')+'</div>')+
      '<p class="fineprint">Перед списанием монет сервер повторно проверит доступность билетов, баланс и условия участия.</p></section></div>';
    } else if (state.modal==='confirm' && state.pendingIntent) {
      const intent=state.pendingIntent;
      html='<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true"><div class="modal-head"><div><h2>Подтвердить участие</h2><p>Проверь детали перед списанием</p></div><button class="close-btn" data-action="close">×</button></div><div class="list-card"><strong>'+esc(intent.eventTitle)+'</strong><p class="fineprint">Билетов: '+num(intent.quantity)+' · '+num(intent.unitPrice)+' монет за билет</p></div><div class="modal-total"><span>Будет списано</span><strong>'+num(intent.totalCost)+' монет</strong></div><p class="detail-copy">Подтверждение действует до '+date(intent.expiresAt)+'. Нажми кнопку только если согласен с суммой.</p><div class="modal-actions"><button class="secondary-btn" data-action="close">Отмена</button><button class="primary-btn" data-action="confirm-buy" '+(state.busy?'disabled':'')+'>Подтвердить</button></div></section></div>';
    } else if (state.modal==='coins') {
      html='<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true"><div class="modal-head"><div><h2>Запросить монеты</h2><p>Бесплатные игровые монеты</p></div><button class="close-btn" data-action="close">×</button></div><p class="detail-copy">Выбери сумму и напиши коротко, зачем тебе нужны игровые монеты. Решение принимает администрация.</p><div class="preset-row">'+[500,1000,2000].map(amount=>'<button class="preset '+(state.coinAmount===amount?'selected':'')+'" data-amount="'+amount+'">'+num(amount)+'</button>').join('')+'</div><label class="field-label" for="coin-message">Комментарий</label><textarea class="textarea" id="coin-message" maxlength="1000" placeholder="Например: хочу участвовать в новом дропе"></textarea><p class="fineprint">Сумма запроса: от 1 до 100 000 игровых монет. Монеты появятся на балансе только после одобрения.</p><button class="primary-btn full" style="margin-top:15px" data-action="send-coins" '+(state.busy?'disabled':'')+'>Отправить запрос '+icons.arrow+'</button></section></div>';
    }
    if (html) root.insertAdjacentHTML('beforeend',html);
  }
  function openEvent(id) {
    const event=(state.data.events || []).find(item=>String(item.id)===String(id));
    if (!event) return;
    state.selectedEvent=event;state.quantity=1;state.modal='event';render();
  }
  async function refresh() {
    const result=await api('state');state.data=result.state;render();
  }
  async function action(name, target) {
    if (state.busy) return;
    try {
      if (name==='close') { state.modal=null;state.pendingIntent=null;render();return; }
      if (name==='backdrop' && target?.classList.contains('modal-backdrop')) { state.modal=null;state.pendingIntent=null;render();return; }
      if (name==='minus' || name==='plus') { state.quantity=Math.max(1,Math.min(20,state.quantity+(name==='plus'?1:-1)));render();return; }
      if (name==='prepare-buy') {
        state.busy=true;render();
        const result=await api('prepare-buy',{method:'POST',body:{eventId:state.selectedEvent.id,quantity:state.quantity,requestId:requestId()}});
        state.pendingIntent=result;state.modal='confirm';state.busy=false;render();return;
      }
      if (name==='confirm-buy') {
        state.busy=true;render();
        const result=await api('confirm-buy',{method:'POST',body:{intentId:state.pendingIntent.intentId}});
        state.data=result.state;state.modal=null;state.pendingIntent=null;state.busy=false;render();toast('Билеты оформлены. Удачи в розыгрыше!');return;
      }
      if (name==='request-coins') {state.modal='coins';state.coinAmount=1000;render();return;}
      if (name==='send-coins') {
        const message=document.getElementById('coin-message')?.value?.trim() || '';
        if(message.length<3){toast('Добавь короткий комментарий к запросу.');return;}
        state.busy=true;render();
        const result=await api('request-coins',{method:'POST',body:{amount:state.coinAmount,message,requestId:requestId()}});
        state.data=result.state;state.modal=null;state.busy=false;render();toast('Запрос отправлен администрации.');return;
      }
      if (name==='refresh') {await refresh();toast('Данные обновлены.');return;}
      if (name==='notifications') {state.page='profile';render();return;}
      if (name==='open-site') {if(tg && state.siteUrl)tg.openLink(state.siteUrl);return;}
    } catch(error) {
      state.busy=false;render();toast(error.message || 'Не удалось выполнить действие.');
    }
  }
  root.addEventListener('click',event=>{
    const page=event.target.closest('[data-page]');
    if(page){state.page=page.dataset.page;state.modal=null;render();return;}
    const eventCard=event.target.closest('[data-event]');
    if(eventCard){openEvent(eventCard.dataset.event);return;}
    const amount=event.target.closest('[data-amount]');
    if(amount){state.coinAmount=Number(amount.dataset.amount);document.querySelectorAll('[data-amount]').forEach(node=>node.classList.toggle('selected',Number(node.dataset.amount)===state.coinAmount));return;}
    const button=event.target.closest('[data-action]');
    if(button){action(button.dataset.action,button.closest('.modal-backdrop'));return;}
  });
  async function bootstrap() {
    loading();
    if (!tg || !tg.initData) {
      errorScreen('Открой Mini App в Telegram','Это приложение работает внутри Telegram. Вернись в чат с ботом и нажми кнопку «Открыть кабинет».','Обновить',()=>location.reload());return;
    }
    try {
      tg.ready();tg.expand();
      try {tg.setHeaderColor('#090d12');tg.setBackgroundColor('#090d12');tg.setBottomBarColor('#0d141b');} catch {}
      const result=await fetch('/api/miniapp/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({initData:tg.initData}),cache:'no-store'});
      const data=await result.json();
      if(!result.ok)throw new Error(data.error || 'Не удалось проверить Telegram.');
      if(!data.linked) {
        errorScreen('Сначала подключи аккаунт','Telegram ещё не связан с аккаунтом Пар\'ИМБА\'нК. Открой страницу подключения на сайте, подтверди свой Telegram и вернись сюда.','Открыть привязку',()=>tg.openLink(data.linkUrl));return;
      }
      state.token=data.token;state.data=data.state;state.siteUrl=data.siteUrl;render();
      if(tg.BackButton){tg.BackButton.onClick(()=>{if(state.modal){state.modal=null;state.pendingIntent=null;render();}else if(state.page!=='home'){state.page='home';render();}else tg.close();});}
      document.addEventListener('visibilitychange',()=>{if(!document.hidden && state.token)refresh().catch(()=>{});});
    } catch(error) {
      errorScreen('Не удалось открыть кабинет',error.message || 'Попробуй закрыть Mini App и открыть его снова.','Повторить',()=>location.reload());
    }
  }
  bootstrap();
})();
