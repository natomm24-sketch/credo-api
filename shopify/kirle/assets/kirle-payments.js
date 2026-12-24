(()=>{
  const esc=value=>String(value??'').replace(/[&<>'"]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
  const money=minor=>`${new Intl.NumberFormat('ka-GE',{maximumFractionDigits:2}).format((Number(minor)||0)/100)} ₾`;
  const selectedVariant=root=>{
    const id=document.querySelector('#MvVariantSelect')?.value||document.querySelector('#MvProductForm input[name="id"]')?.value;
    return root.context.product?.variants?.find(item=>String(item.id)===String(id))||root.context.product?.variants?.[0];
  };
  const itemsFor=root=>{
    if(root.context.mode==='cart')return (root.context.cart?.items||[]).map(item=>({id:item.variant_id,handle:item.handle,quantity:item.quantity,title:item.product_title||item.title,variant:item.variant_title||'',price:item.final_price||item.price,image:item.image||item.featured_image?.url||''}));
    const variant=selectedVariant(root);if(!variant)return[];
    return [{id:variant.id,handle:root.context.product?.handle,quantity:1,title:root.context.product?.title||'',variant:variant.title==='Default Title'?'':variant.title,price:variant.price,image:root.context.product?.featured_image||''}];
  };
  const renderOrder=(root,dialog)=>{
    const items=itemsFor(root),subtotal=items.reduce((sum,item)=>sum+(Number(item.price)||0)*(Number(item.quantity)||1),0);
    const region=dialog.querySelector('[data-kp-field="region"]')?.value||'თბილისი';
    const delivery=region==='თბილისი'?800:1100,total=subtotal+delivery;
    dialog.querySelector('[data-kp-order]').innerHTML=items.map((item,index)=>`<div class="kp-order__line">${item.image?`<img src="${esc(item.image)}" width="72" height="82" alt="">`:'<span></span>'}<div><h4>${esc(item.title)}</h4><p>${item.variant?`ვარიანტი: ${esc(item.variant)}`:'ვარიანტი: სტანდარტული'}</p><p>ფასი: ${money(item.price*item.quantity)}</p>${index===items.length-1?`<p>მიწოდება: ${money(delivery)}</p><p>სულ თანხა: ${money(total)}</p>`:''}</div></div>`).join('');
    const label=dialog.querySelector('[data-kp-continue-label]');
    if(label&&dialog.dataset.kpDialog==='cod')label.textContent=`მიწოდების ${delivery/100}₾ გადახდა`;
    const courierInfo=dialog.querySelector('[data-kp-courier-info]');
    if(courierInfo)courierInfo.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h11v10H3zM14 10h4l3 3v3h-7z"></path><circle cx="7" cy="18" r="2"></circle><circle cx="18" cy="18" r="2"></circle></svg><div><b>${region==='თბილისი'?'თბილისში':'რეგიონში'} წინასწარ იხდი მხოლოდ ${delivery/100}₾-ს.</b><p>ეს მიწოდების საფასურია. პროდუქტის თანხას კურიერს მიღებისას გადაუხდი.</p></div>`;
  };
  const closeDialog=dialog=>{dialog.close();document.body.classList.remove('kp-open');};
  const isCredoMethod=method=>method==='split'||method==='credo';
  const safeCredoRedirect=value=>{const url=new URL(value);const host=url.hostname.toLowerCase();if(url.protocol!=='https:'||(host!=='credo.ge'&&!host.endsWith('.credo.ge')))throw new Error('ბანკის დაბრუნებული მისამართი უსაფრთხო არ არის.');return url.toString();};
  const apiPost=async(root,path,body)=>{const response=await fetch(`${root.dataset.kpApiBase}${path}`,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify(body)});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Credo-ს სერვისთან დაკავშირება ვერ მოხერხდა.');return data;};
  const deliveryFor=region=>region==='თბილისი'?800:1100;
  const startKeepz=async(root,items,fields)=>{
    const deliveryZone=fields.region==='თბილისი'?'tbilisi':'region';
    const response=await fetch(root.dataset.kpKeepzApi,{
      method:'POST',
      headers:{'Content-Type':'application/json','Accept':'application/json'},
      body:JSON.stringify({
        customer:{name:fields.name,phone:fields.phone,address:fields.address},
        deliveryZone,
        items:items.map(item=>({handle:item.handle,variantId:String(item.id),quantity:item.quantity})),
        totalInTetri:items.reduce((sum,item)=>sum+Number(item.price)*item.quantity,deliveryFor(fields.region)),
        returnTo:root.context.mode==='cart'?'cart':root.context.product.handle,
      }),
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok||!data.redirectUrl)throw new Error(data.error||'გადახდის დაწყება ვერ მოხერხდა.');
    const url=new URL(data.redirectUrl);
    if(url.protocol!=='https:'||url.username||url.password||url.port||
      (url.hostname!=='ecommerce.ufc.ge'&&url.hostname!=='keepz.me'&&!url.hostname.endsWith('.keepz.me')))throw new Error('გადახდის ბმული არასწორია.');
    window.location.assign(url.href);
  };
  const validate=dialog=>{
    let valid=true;
    dialog.querySelectorAll('[data-kp-field]').forEach(field=>{const value=field.value.trim();let bad=!value;if(field.dataset.kpField==='phone'&&value)bad=!/^5\d{8}$/.test(value.replace(/\D/g,''));field.setAttribute('aria-invalid',String(bad));if(bad)valid=false;});
    const error=dialog.querySelector('[data-kp-error]');if(error)error.textContent=valid?'':'გთხოვ, სწორად შეავსე ყველა სავალდებულო ველი.';
    return valid;
  };
  const continuePayment=async(root,dialog,button)=>{
    const method=dialog.dataset.kpDialog;
    if(!validate(dialog)||button.disabled)return;
    const items=itemsFor(root),variant=selectedVariant(root),error=dialog.querySelector('[data-kp-error]');
    if(root.context.mode==='product'&&(!variant||!variant.available)){error.textContent='არჩეული პროდუქტი ამჟამად არ არის მარაგში.';return;}
    const original=button.innerHTML;button.disabled=true;button.textContent='იტვირთება…';
    try{
      const fields={};dialog.querySelectorAll('[data-kp-field]').forEach(field=>fields[field.dataset.kpField]=field.value.trim());
      if(method==='card'){
        await startKeepz(root,items,fields);
        return;
      }
      if(root.context.mode==='product'&&!isCredoMethod(method)){
        const add=await fetch('/cart/add.js',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({items:[{id:Number(items[0].id),quantity:1}]})});
        if(!add.ok)throw new Error('პროდუქტის კალათაში დამატება ვერ მოხერხდა.');
      }
      if(isCredoMethod(method)){
        const result=await apiPost(root,'/start',{method:method==='split'?'dakavi':'installment',deliveryZone:fields.region==='თბილისი'?'tbilisi':'region',items:items.map(item=>({handle:item.handle,variantId:String(item.id),quantity:item.quantity}))});
        if(result.redirectUrl){window.location.assign(safeCredoRedirect(result.redirectUrl));return;}
        throw new Error('Credo-ს გადამისამართების ბმული ვერ მივიღეთ.');
      }
      const labels={cod:'კურიერთან გადახდა'};
      const update=await fetch('/cart/update.js',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({attributes:{'გადახდის სასურველი მეთოდი':labels[method],'მომხმარებელი':fields.name,'ტელეფონი':fields.phone,'რეგიონი':fields.region,'მისამართი':fields.address}})});
      if(!update.ok)throw new Error('შეკვეთის მონაცემების შენახვა ვერ მოხერხდა.');
      window.location.assign('/checkout');
    }catch(err){error.textContent=err.message||'დაფიქსირდა შეცდომა.';button.disabled=false;button.innerHTML=original;}
  };
  document.querySelectorAll('[data-kirle-payments]').forEach(root=>{
    try{root.context=JSON.parse(root.querySelector('[data-kp-context]').textContent);}catch(_){return;}
    const paymentState=new URLSearchParams(window.location.search).get('keepz');
    const status=root.querySelector('[data-kp-keepz-status]');
    const statusText=new Map([
      ['paid','გადახდა დადასტურებულია.'],
      ['failed','გადახდა ვერ დასრულდა. შეგიძლია ხელახლა სცადო.'],
      ['pending','გადახდის დადასტურებას ველოდებით.'],
    ]).get(paymentState);
    if(status&&statusText){
      status.textContent=statusText;
      status.hidden=false;
    }
    root.querySelectorAll('[data-kp-open]').forEach(trigger=>trigger.addEventListener('click',()=>{const dialog=root.querySelector(`[data-kp-dialog="${trigger.dataset.kpOpen}"]`);if(!dialog)return;renderOrder(root,dialog);dialog.showModal();document.body.classList.add('kp-open');}));
    root.querySelectorAll('[data-kp-close]').forEach(button=>button.addEventListener('click',()=>closeDialog(button.closest('dialog'))));
    root.querySelectorAll('[data-kp-continue]').forEach(button=>button.addEventListener('click',()=>continuePayment(root,button.closest('dialog'),button)));
    root.querySelectorAll('[data-kp-field="region"]').forEach(select=>select.addEventListener('change',()=>renderOrder(root,select.closest('dialog'))));
    root.querySelectorAll('.kp-dialog').forEach(dialog=>{dialog.addEventListener('cancel',()=>document.body.classList.remove('kp-open'));dialog.addEventListener('click',event=>{if(event.target===dialog)closeDialog(dialog);});});
  });
})();



