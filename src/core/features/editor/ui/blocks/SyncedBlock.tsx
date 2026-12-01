import {useState} from 'react';
import type {SyncedContent} from '../../../../shared/api/content';
import {nativeSyncedBlock} from '../../synced/content';
import type {BlockActions,EditorBlock,InlineSpan,RichText,SyncedReferenceBlockData,SyncedSourceBlockData} from '../types';
import {HeadingBlock} from './HeadingBlock';
import {ParagraphBlock} from './ParagraphBlock';
import {QuoteBlock} from './QuoteBlock';
import {useTaskPage} from './TaskPageContext';
import {mutate,operationKey,errorMessage} from '../../../../client/transport';

function SyncedBody({id,content,canEdit,onChange,copy}:{
 id:string;
 content:SyncedContent<InlineSpan>;
 canEdit:boolean;
 onChange:(text:RichText)=>void;
 copy?:boolean;
}){
 const block={id,...nativeSyncedBlock(content)};
 switch(block.type){
  case 'heading':return <HeadingBlock block={block} canEdit={canEdit} onChange={next=>onChange(next.text)}/>;
  case 'quote':return <QuoteBlock block={block} canEdit={canEdit} onChange={next=>onChange(next.text)}/>;
  case 'paragraph':return <ParagraphBlock block={block} canEdit={canEdit} onChange={next=>onChange(next.text)} label={copy?'Synced paragraph':undefined}/>;
 }
}

export function SyncedBlock({block,canEdit,onChange,actions}:{
 block:SyncedReferenceBlockData|SyncedSourceBlockData;
 canEdit:boolean;
 onChange:(next:EditorBlock)=>void;
 actions?:BlockActions;
}){
 const page=useTaskPage();
 const [draft,setDraft]=useState<{text:RichText;sourceRevisionId?:string}>();
 const [saving,setSaving]=useState(false);
 const [error,setError]=useState<unknown>();
 const errorMessageElement=error?<p role="alert">{errorMessage(error)}</p>:null;

 if(block.type==='synced-source')return <section aria-label="Synced source">
  <p className="text-ui text-ink-muted">Synced source {canEdit?<button type="button" onClick={()=>void navigator.clipboard.writeText(`${location.origin}/app/pages/${page?.pageId}#synced-block=${block.id}`).catch(setError)}>Copy synced block link</button>:null}</p>
  <SyncedBody id={block.id} content={block} canEdit={canEdit} onChange={text=>onChange({...block,text})}/>
  {errorMessageElement}
 </section>;

 const resolution=block.synced;
 if(resolution?.state==='deleted')return <aside aria-label="Deleted source">The source of this block was deleted.</aside>;
 if(resolution?.state==='trashed')return <aside aria-label="Trashed source">Source: {resolution.sourceTitle} (trashed)</aside>;
 if(resolution?.state!=='ready')return <aside aria-label="Access needed">Access needed to view this synced block.</aside>;
 const content={text:resolution.text as unknown as RichText,format:resolution.format};
 if(resolution.static)return <section aria-label="Static copy">
  <p className="text-ui text-ink-muted">Source: {resolution.sourceTitle}</p>
  <SyncedBody id={block.id} content={content} canEdit={false} onChange={()=>{}}/>
 </section>;

 const editable=canEdit&&!!resolution.canEdit&&!!page;
 async function save(){
  if(!draft||!page)return;
  setSaving(true);
  setError(undefined);
  try{
   await mutate(`/api/pages/${page.pageId}/synced/${block.id}`,{
    operationKey:operationKey(),
    expectedCopyRevisionId:block.copyRevisionId,
    expectedSourceRevisionId:draft.sourceRevisionId,
    text:draft.text,
   },'PATCH');
   await actions?.onSyncedSaved?.();
   setDraft(current=>current===draft?undefined:current);
  }catch(cause){setError(cause);}
  finally{setSaving(false);}
 }

 return <section aria-label="Synced copy">
  <p className="text-ui text-ink-muted">Source: <a href={`/app/pages/${resolution.sourcePageId}`}>{resolution.sourceTitle}</a></p>
  <SyncedBody id={block.id} content={{...content,text:editable&&draft?draft.text:content.text}} canEdit={editable} copy onChange={text=>setDraft(current=>({text,sourceRevisionId:current?current.sourceRevisionId:resolution.sourceRevisionId}))}/>
  {editable?<button disabled={!draft||saving} type="button" onClick={()=>void save()}>{saving?'Saving synced block…':'Save synced block'}</button>:<p className="text-ui text-ink-muted">Read only. Editing requires edit access to both this page and its source.</p>}
  {draft?<p role="status">Unsaved synced text. Save this block before leaving.</p>:null}
  {errorMessageElement}
 </section>;
}
