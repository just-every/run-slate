import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {expect} from '@playwright/test';
import {ok} from './two-people-support.mjs';
import {tap,type,checkpoint} from './touch-controls.mjs';
import {saveAndMeasureSyncedCopy} from './synced-refresh.mjs';

export async function syncedJourney(state,width){
 const {origin,context,api}=state,key=()=>randomUUID(),title='Incident escalation source';
 const attribution='Harbor dispatch';
 const variants=[
  {kind:'paragraph',initial:'Contact the incident coordinator.',changed:'Contact the duty lead immediately.',label:'Synced paragraph',format:{}},
  {kind:'heading',initial:'Response procedures',changed:'Emergency response procedures',label:'Heading level 3',format:{level:3},selector:'h4'},
  {kind:'quote',initial:'Keep the response channel clear.',changed:'Use the response channel for urgent updates.',label:'Quote',format:{attribution},selector:'blockquote'},
 ].map(variant=>({...variant,id:key()}));
 const container=(await ok(context,origin,'POST','/api/containers',{operationKey:key(),name:'Incident source team',visibility:'private'})).value.id;
 const create=async(title,blocks)=>(await ok(context,origin,'POST','/api/pages',{operationKey:key(),containerId:container,title,blocks})).value.pageId;
 const contents=treePosition=>({id:key(),blockType:'table-of-contents',content:{minLevel:3,maxLevel:3,style:'flat'},treePosition});
 const source=await create(title,[...variants.map(({id,kind,initial,format},index)=>({
  id,blockType:kind,content:{text:[{text:initial}],...format},treePosition:String(index),
 })),contents(String(variants.length))]);
 const copies=await Promise.all(['Response plan','Duty guide'].map(name=>create(name,[contents('0')])));
 const heading=variants.find(variant=>variant.kind==='heading');
 const browser=context.browser(),viewport={width,height:width===390?844:1000};
 const owner=await browser.newContext({viewport,hasTouch:true,isMobile:width===390,storageState:await context.storageState(),permissions:['clipboard-read','clipboard-write'],locale:'en-US'});
 const reader=await browser.newContext({viewport,hasTouch:true,isMobile:width===390,locale:'en-US'}),errors=[];
 for(const ctx of [owner,reader]){ctx.on('page',page=>{page.on('pageerror',cause=>errors.push(String(cause)));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});});ctx.on('requestfailed',request=>errors.push(request.failure()?.errorText));ctx.on('response',response=>{if(response.status()>=400)errors.push(`${new URL(response.url()).pathname} ${response.status()}`);});}
 const liveCopies=page=>page.getByRole('region',{name:'Synced copy',exact:true});
 async function expectFormatting(block,variant,text){
  await expect(variant.selector?block.locator(variant.selector):block).toContainText(text);
  if(variant.kind==='quote')await expect(block.locator('figcaption')).toHaveText(attribution);
 }
 try{
  const page=await owner.newPage();
  await page.goto(`${origin}/app/pages/${source}`,{waitUntil:'networkidle'});
  const links=[];
  for(const variant of variants){
   const block=page.locator(`[data-block-id="${variant.id}"]`);
   const handle=block.getByRole('button',{name:/Block actions for/});
   await expect(handle).toHaveAttribute('data-tooltip','Block actions');
   await tap(handle);
   await tap(page.getByRole('menuitem',{name:'Make synced',exact:true}));
   const linkButton=block.getByRole('button',{name:'Copy synced block link',exact:true});
   await expect(linkButton).toBeVisible();
   await expect.poll(async()=>(await api(`/api/pages/${source}`)).blocks.find(item=>item.id===variant.id)?.blockType).toBe('synced-source');
   await expectFormatting(block,variant,variant.initial);
   await tap(linkButton);
   const link=await page.evaluate(()=>navigator.clipboard.readText());
   assert.equal(link,`${origin}/app/pages/${source}#synced-block=${variant.id}`);
   links.push(link);
  }
  await expect(page.getByRole('navigation',{name:'Page contents'}).getByRole('link',{name:heading.initial,exact:true})).toHaveAttribute('href',`#block-${heading.id}`);
  await checkpoint(page,'synced sources made');

  for(const id of copies){
   await page.goto(`${origin}/app/pages/${id}`,{waitUntil:'networkidle'});
   for(const [index,link] of links.entries()){
    await tap(page.getByRole('button',{name:/Add block/}));
    await tap(page.getByRole('option',{name:'Synced block',exact:true}));
    const dialog=page.getByRole('dialog',{name:'Insert synced block',exact:true});
    await type(page,dialog.getByRole('textbox',{name:'Source block link',exact:true}),link);
    await tap(dialog.getByRole('button',{name:'Insert synced copy',exact:true}));
    await expect(dialog).toBeHidden();
    const copy=liveCopies(page).nth(index);
    await expect(copy.getByRole('link',{name:title,exact:true})).toBeVisible();
    await expectFormatting(copy,variants[index],variants[index].initial);
   }
  }
  await state.page.goto(`${origin}/app/pages/${copies[1]}`,{waitUntil:'networkidle'});
  await expect(liveCopies(state.page)).toHaveCount(variants.length);
  const ordinaryCopyIds=await liveCopies(state.page).evaluateAll(copies=>copies.map(copy=>copy.closest('[data-block-id]').dataset.blockId));
  const headingAnchor=`#block-${ordinaryCopyIds[variants.indexOf(heading)]}`;
  await page.goto(`${origin}/app/pages/${copies[0]}`,{waitUntil:'networkidle'});
  for(const [index,variant] of variants.entries()){
   const copy=liveCopies(page).nth(index),other=liveCopies(state.page).nth(index);
   await type(page,copy.getByRole('textbox',{name:variant.label,exact:true}),variant.changed);
   await saveAndMeasureSyncedCopy(page,copy,other,variant.changed);
   await expectFormatting(other,variant,variant.changed);
  }
  await expect(state.page.getByRole('navigation',{name:'Page contents'}).getByRole('link',{name:heading.changed,exact:true})).toHaveAttribute('href',headingAnchor);
  await state.page.locator('details.page-outline > summary').click();
  await expect(state.page.getByRole('navigation',{name:'Page outline'}).getByRole('button',{name:heading.changed,exact:true})).toBeVisible();
  await checkpoint(page,'synced copies edited');

  const readerId=(await api('/api/members')).items.find(member=>member.displayName==='Morgan Reader').id;
  await ok(context,origin,'POST','/api/sharing',{operationKey:key(),targetKind:'page',targetId:copies[0],principalKind:'member',principalId:readerId,level:'edit'});
  await reader.addCookies([{name:'slate_session',value:state.readerCookie.split('=')[1],url:origin}]);
  const denied=await reader.newPage();
  async function expectAccessNeeded(){
   await denied.goto(`${origin}/app/pages/${copies[0]}`,{waitUntil:'networkidle'});
   await expect(denied.getByRole('complementary',{name:'Access needed',exact:true})).toHaveCount(variants.length);
   for(const variant of variants)await expect(denied.locator('body')).not.toContainText(variant.changed);
   await expect(denied.locator('body')).not.toContainText(title);
   await expect(denied.locator('body')).not.toContainText(attribution);
   await expect(denied.getByRole('navigation',{name:'Page contents'})).toHaveCount(0);
   await expect(denied.locator('details.page-outline')).toHaveCount(0);
  }
  await expectAccessNeeded();
  await checkpoint(denied,'synced source access needed');
  await denied.goto(origin+'/app',{waitUntil:'networkidle'});

  const doc=await api(`/api/pages/${source}`);
  await ok(context,origin,'POST',`/api/archive/${source}`,{operationKey:key(),expectedRevisionId:doc.page.revisionId,action:'trash'});
  await page.goto(origin+'/app/archive',{waitUntil:'networkidle'});
  await tap(page.getByRole('group',{name:'Archive and trash',exact:true}).getByRole('button',{name:'Trash',exact:true}));
  const row=page.locator('.archive-list li').filter({has:page.getByRole('heading',{name:title,exact:true})});
  await tap(row.getByRole('button',{name:'Delete permanently',exact:true}));
  const deleting=page.getByRole('dialog',{name:`Permanently delete ${title}?`,exact:true});
  await expect(deleting.getByRole('checkbox')).toHaveCount(1);
  await tap(deleting.getByRole('checkbox',{name:title,exact:true}));
  await type(page,deleting.getByRole('textbox',{name:'Type the page title',exact:true}),title);
  await checkpoint(page,'synced source deletion confirmation');
  await tap(deleting.getByRole('button',{name:'Delete permanently',exact:true}));
  await expect(deleting).toBeHidden();

  await expectAccessNeeded();
  for(const [index,id] of copies.entries()){
   await page.goto(`${origin}/app/pages/${id}`,{waitUntil:'networkidle'});
   await expect(liveCopies(page)).toHaveCount(0);
   await expect(page.getByRole('button',{name:'Save synced block',exact:true})).toHaveCount(0);
   const editor=page.locator('[data-page-editor]');
   const retained=editor.getByRole('region',{name:'Static copy',exact:true});
   await expect(retained).toHaveCount(index===0?variants.length:0);
   for(const [blockIndex,variant] of variants.entries())await expectFormatting(index===0?retained.nth(blockIndex):editor,variant,variant.changed);
   await expect(editor.getByRole('navigation',{name:'Page contents'}).getByRole('link',{name:heading.changed,exact:true})).toBeVisible();
   await expect(editor).toContainText(`Source: ${title}`);
   await checkpoint(page,`synced static copies after deletion on page ${index+1}`);
  }
  const ordinary=await api(`/api/pages/${copies[1]}`);
  assert.deepEqual(ordinaryCopyIds.map(id=>ordinary.blocks.find(block=>block.id===id)?.blockType),variants.map(variant=>variant.kind));
  assert.deepEqual(errors,[],'Synced screens have no failed request, browser error or hydration mismatch.');
 }finally{await owner.close();await reader.close();}
 console.log(`BLOCK-011 synced paragraphs, headings and quotes, live copies, access needed and static deletion passed at ${width}px`);
}
