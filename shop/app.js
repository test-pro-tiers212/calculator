let products = []; let visibleProducts = []; let nextCursor = null; let searchVersion = 0; let cartReady = false;
const categories=['All','Home & Living','Jewelry','Art & Prints','Accessories','Gifts'];
const $=s=>document.querySelector(s); const modal=$('#modal'); let category='All', query='';
let cart=ShopStore.readCartRaw(localStorage.getItem('hh-cart')); let user=''; let orderInFlight=false; let testPayments=false;
const money=n=>`$${n.toFixed(2)}`;
const escapeHtml=value=>String(value).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const image=p=>/^photo-[A-Za-z0-9-]+$/.test(p.image)?`https://images.unsplash.com/${p.image}?auto=format&fit=crop&w=600&q=80`:'';
function save(){localStorage.setItem('hh-cart',JSON.stringify(cart)); $('#cart-count').textContent=Object.values(cart).reduce((a,b)=>a+b,0)}
function remember(items){const known=new Map(products.map(product=>[product.id,product]));for(const product of items)known.set(product.id,product);products=Array.from(known.values());}
function draw(){
  $('#filters').innerHTML=categories.map(c=>`<button data-category="${escapeHtml(c)}" class="${c===category?'active':''}">${escapeHtml(c)}</button>`).join('');
  $('#result-count').textContent=`${visibleProducts.length} shown`; $('#empty').hidden=!!visibleProducts.length;
  $('#grid').innerHTML=visibleProducts.map(p=>`<article class="card"><div class="card-image" style="background-image:url('${image(p)}')"><span>${escapeHtml(p.tag)}</span></div><h3>${escapeHtml(p.name)}</h3><p>${escapeHtml(p.shop)}</p><div class="card-bottom"><strong>${money(p.price)}</strong><button data-add="${p.id}" aria-label="Add ${escapeHtml(p.name)} to cart" ${cartReady?'':'disabled'}>+</button></div></article>`).join('');
  $('#load-more').hidden=nextCursor===null;
}
async function render(append=false){
  const version=append?searchVersion:++searchVersion;
  if(!append){visibleProducts=[];nextCursor=null;draw();$('#empty').hidden=true;}
  $('#catalog-error').hidden=true; $('#load-more').disabled=true;
  const params=new URLSearchParams({q:query,category}); if(append && nextCursor!==null)params.set('after',String(nextCursor));
  try {
    const result=await api(`/api/products?${params}`);
    if(version!==searchVersion)return;
    remember(result.products); visibleProducts=append?visibleProducts.concat(result.products):result.products; nextCursor=result.nextCursor; draw();
  } catch {
    if(version!==searchVersion)return;
    $('#empty').hidden=true; $('#catalog-error').textContent='Products could not be loaded. Search again to retry.'; $('#catalog-error').hidden=false;
  } finally {if(version===searchVersion)$('#load-more').disabled=false;}
}
async function hydrateCart(){
  const ids=Object.keys(cart);
  if(!ids.length){cartReady=true;save();draw();$('#cart-open').disabled=false;return;}
  try {
    const batches=[];for(let i=0;i<ids.length;i+=100)batches.push(ids.slice(i,i+100));
    const results=await Promise.all(batches.map(batch=>api(`/api/products?ids=${batch.join(',')}`)));
    const items=results.flatMap(result=>result.products); remember(items);
    cart=ShopStore.readCart(JSON.stringify(cart),items); cartReady=true;save();draw();
  } catch {$('#cart-count').textContent=Object.values(cart).reduce((a,b)=>a+b,0);}
  finally {$('#cart-open').disabled=false;}
}
function show(content){$('#modal-content').innerHTML=`<div class="modal-inner"><div class="modal-head"><h2>${content.title}</h2><button class="close" aria-label="Close">×</button></div>${content.body}</div>`;if(!modal.open)modal.showModal()}
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  const result = await response.json();
  if (!response.ok) { const error=new Error(result.error || 'Please try again.'); error.status=response.status; throw error; }
  return result;
}
function account(mode='signin') {
  show({title:mode==='signin'?'Welcome back.':'Join the community.',body:`<p>Use a test account for this local prototype.</p><form id="account-form"><label for="email">Email address</label><input id="email" type="email" required maxlength="254" autocomplete="email"><label for="password">Password</label><input id="password" type="password" required minlength="8" autocomplete="${mode==='signin'?'current-password':'new-password'}"><p class="error" id="account-error" role="alert"></p><button class="primary">${mode==='signin'?'Sign in':'Create account'}</button></form><p>${mode==='signin'?"New around here?":"Already have an account?"} <button class="link" id="switch-account">${mode==='signin'?'Create an account':'Sign in'}</button></p>`});
  $('#switch-account').onclick=()=>account(mode==='signin'?'signup':'signin');
  $('#account-form').onsubmit=async e=>{
    e.preventDefault();
    const form=e.currentTarget, button=form.querySelector('button'), error=form.querySelector('#account-error');
    button.disabled=true; error.textContent='';
    try {
      const result=await api(mode==='signin'?'/api/signin':'/api/signup',{email:form.querySelector('#email').value,password:form.querySelector('#password').value});
      user=result.user; $('#account').textContent='Account'; modal.close();
    } catch (err) { error.textContent=err.message || 'Unable to connect. Please try again.'; }
    finally { button.disabled=false; }
  };
}
function cartView(){if(!cartReady){show({title:'Your cart',body:'<p>Cart products could not be loaded. Reload the page to try again.</p>'});return;}const items=products.filter(p=>cart[p.id]);const total=ShopStore.cartTotal(cart, products);show({title:'Your cart',body:(items.length || pendingOrder())?`${items.map(p=>`<div class="cart-row"><img src="${image(p)}" alt=""><div><strong>${escapeHtml(p.name)}</strong><p>${money(p.price)} · Qty ${cart[p.id]}</p><button data-remove="${p.id}">Remove one</button></div></div>`).join('')}<div class="total"><strong>Subtotal</strong><strong>${money(total)}</strong></div><p>Shipping and taxes are not calculated in this demo.</p><button class="primary" id="checkout">${pendingOrder()?'Resolve previous checkout':'Continue to checkout'}</button>`:'<p>Your cart is waiting for something special.</p>'}); const checkout=$('#checkout');if(checkout)checkout.onclick=checkoutView}
function pendingOrder(){return ShopStore.readPending(sessionStorage.getItem('hh-pending-order'));}
function confirmOrder(pending, totalCents){
  sessionStorage.removeItem('hh-pending-order');
  cart=ShopStore.subtractPurchased(ShopStore.readCartRaw(localStorage.getItem('hh-cart')), pending.details.items); save();
  const message=pending.kind==='payment'?'Your test payment is complete. Nothing will be shipped.':'Your demo order has been saved. No payment was collected and nothing will be shipped.';
  show({title:'Thank you!',body:`<p>${message}</p><p id="order-reference"></p><button class="primary" id="continue">Continue shopping</button>`});
  $('#order-reference').textContent=`Order reference: ${pending.id} · Total: ${money(totalCents/100)}`;
  $('#continue').onclick=()=>modal.close();
}
function expiredCheckout(){
  show({title:'Checkout expired',body:'<p>The test payment session expired without payment. Your cart is still available.</p><button class="primary" id="new-checkout">Start a new checkout</button>'});
  $('#new-checkout').onclick=()=>{sessionStorage.removeItem('hh-pending-order');checkoutView();};
}
async function submitOrder(pending, button, error, isRetry=false){
  if(orderInFlight) return;
  orderInFlight=true; button.disabled=true; error.textContent='';
  try {
    if (pending.kind==='payment') {
      if (isRetry) {
        const status=await api(`/api/test-payments?request=${encodeURIComponent(pending.id)}`);
        if (status.status==='paid') { confirmOrder(pending,status.totalCents); return; }
        if (status.status==='expired') { expiredCheckout(); return; }
      }
      const result=await api('/api/test-payments',{...pending.details,requestId:pending.id});
      window.location.assign(result.url);
      return;
    }
    const result=await api('/api/orders',{...pending.details,requestId:pending.id});
    confirmOrder(pending,result.totalCents);
  } catch (err) {
    if (!isRetry && err.status===400) { sessionStorage.removeItem('hh-pending-order'); error.textContent=err.message; }
    else error.textContent='We could not confirm the order. Retry this attempt before placing another.';
  } finally {
    orderInFlight=false; button.disabled=false;
    if ($('#retry-order')) $('#retry-order').disabled=false;
    if ($('#discard-order')) $('#discard-order').disabled=false;
  }
}
function checkoutView(){
  const pending=pendingOrder();
  if(pending){
    show({title:'Continue checkout',body:`<p>Your previous checkout may have been saved. Retry it to confirm before placing another.</p><p id="pending-reference"></p><p id="checkout-error" class="error" role="alert"></p><button class="primary" id="retry-order">Retry previous order</button><p>If you discard this attempt, check your account history first; it may already have been saved.</p><button class="link" id="discard-order">Discard this attempt</button>`});
    $('#pending-reference').textContent=`Order reference: ${pending.id}`;
    $('#retry-order').disabled=orderInFlight;
    $('#discard-order').disabled=orderInFlight;
    $('#retry-order').onclick=()=>submitOrder(pending,$('#retry-order'),$('#checkout-error'),true);
    $('#discard-order').onclick=()=>{if(orderInFlight) return; sessionStorage.removeItem('hh-pending-order');checkoutView();};
    return;
  }
  show({title:'Checkout',body:`<p>Use demo checkout or a test card when available. No real payment will be collected and nothing will be shipped.</p><form id="checkout-form"><label for="checkout-email">Email address</label><input id="checkout-email" type="email" maxlength="254" required><label for="address">Shipping address</label><input id="address" maxlength="200" required autocomplete="street-address"><label for="city">City</label><input id="city" maxlength="100" required autocomplete="address-level2"><p id="checkout-error" class="error" role="alert"></p><button class="primary" type="submit" value="demo">Place demo order</button>${testPayments?'<button class="primary" type="submit" value="payment">Pay with test card</button>':''}</form>`});
  $('#checkout-email').value=user;
  $('#checkout-form').onsubmit=async e=>{
    e.preventDefault();
    if (orderInFlight) return;
    const form=e.currentTarget, button=e.submitter || form.querySelector('button'), error=form.querySelector('#checkout-error');
    const buttons=Array.from(form.querySelectorAll('button[type="submit"]'));
    buttons.forEach(item=>{item.disabled=true;});
    const details={email:form.querySelector('#checkout-email').value.trim(),address:form.querySelector('#address').value.trim(),city:form.querySelector('#city').value.trim(),items:{...cart}};
    const pending={fingerprint:JSON.stringify(details),id:crypto.randomUUID(),kind:e.submitter?.value==='payment'?'payment':'demo',details};
    sessionStorage.setItem('hh-pending-order',JSON.stringify({fingerprint:pending.fingerprint,id:pending.id,kind:pending.kind}));
    await submitOrder(pending,button,error);
    buttons.forEach(item=>{item.disabled=false;});
    if (pendingOrder() && form.isConnected) checkoutView();
  };
}
document.addEventListener('click',e=>{const cat=e.target.closest('[data-category]');if(cat){category=cat.dataset.category;render();$('#products').scrollIntoView();}const add=e.target.closest('[data-add]');if(add && cartReady){const id=add.dataset.add;cart[id]=Math.min((cart[id]||0)+1,99);save();add.textContent='✓';setTimeout(()=>{add.textContent='+'},800)}const remove=e.target.closest('[data-remove]');if(remove){const id=remove.dataset.remove;if(--cart[id]<=0)delete cart[id];save();cartView()}if(e.target.closest('.close'))modal.close()});
$('#search-form').onsubmit=e=>{e.preventDefault();query=$('#search').value.trim().toLowerCase();category='All';render();$('#products').scrollIntoView()};
$('#account').onclick=()=>{
  if (!user) return account();
  show({title:'Your account',body:`<p>Signed in to your prototype account.</p><p id="signed-in-email"></p><h3>Recent demo orders</h3><div id="order-history" aria-live="polite">Loading orders…</div><p id="signout-error" class="error" role="alert"></p><button class="primary" id="signout">Sign out</button>`});
  $('#signed-in-email').textContent=user;
  const history=$('#order-history');
  api('/api/orders').then(result=>{
    if (!history.isConnected) return;
    history.textContent='';
    if (!result.orders.length) { history.textContent='No demo orders yet.'; return; }
    const list=document.createElement('ul');
    for (const order of result.orders) {
      const item=document.createElement('li');
      item.textContent=`${new Date(order.createdAt).toLocaleDateString()} · ${money(order.totalCents/100)} · ${order.kind} · ${order.id}`;
      list.appendChild(item);
    }
    history.appendChild(list);
  }).catch(()=>{ if(history.isConnected) history.textContent='Could not load orders. Please try again.'; });
  $('#signout').onclick=async()=>{
    const button=$('#signout'); button.disabled=true;
    try { await api('/api/signout',{}); user=''; $('#account').textContent='Sign in'; modal.close(); }
    catch { $('#signout-error').textContent='Unable to sign out. Please try again.'; button.disabled=false; }
  };
};
$('#cart-open').onclick=cartView; $('#load-more').onclick=()=>render(true); hydrateCart(); render();
Promise.all([api('/api/session').catch(()=>({user:null})),api('/api/payment-config').catch(()=>({testPayments:false}))]).then(async ([result,config])=>{
  user=result.user||''; testPayments=config.testPayments; $('#account').textContent=user?'Account':'Sign in'; $('#account').disabled=false;
  const params=new URLSearchParams(location.search), request=params.get('request');
  if (!params.has('payment')) return;
  history.replaceState(null,'',location.pathname);
  const pending=pendingOrder();
  if (!pending || pending.kind!=='payment' || pending.id!==request) return;
  try {
    const status=await api(`/api/test-payments?request=${encodeURIComponent(pending.id)}`);
    if(status.status==='paid') { confirmOrder(pending,status.totalCents); return; }
    if(status.status==='expired') { expiredCheckout(); return; }
  } catch {}
  checkoutView();
});
