import type {SyncedContent} from '../../../shared/api/content';

export function canMakeSynced(type: string) {
 return type==='paragraph'||type==='heading'||type==='quote';
}

/** Restore the native block shape for rendering, duplication, or detaching a copy. */
export function nativeSyncedBlock<Text>({text,format}:SyncedContent<Text>, sourceTitle?:string) {
 if(format)return {...format,text};
 return {type:'paragraph' as const,text:sourceTitle?[...text,{text:`\nSource: ${sourceTitle}`}]:text};
}
