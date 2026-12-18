import {checkPage} from '@/main/browser/origin';

export function iconCandidate(page: string, icon: string): boolean {
	if (icon.startsWith('data:'))
		return (
			icon.length <= 128 * 1024 &&
			/^data:image\/(?:png|x-icon|vnd\.microsoft\.icon|jpeg|webp|svg\+xml)[;,]/i.test(
				icon,
			)
		);
	if (icon.length > 4096) return false;
	const target = checkPage(icon, {publicSites: true});
	const source = checkPage(page, {publicSites: true});
	if (!source.allowed || !target.allowed) return false;
	return (
		new URL(icon).origin === new URL(page).origin ||
		(!source.local && !target.local && icon.startsWith('https://'))
	);
}

// Decode inside the sandboxed page and send only a small raster to the workspace.
export function iconScript(icon: string) {
	return `(async()=>{
 const icon=${JSON.stringify(icon)};
 const get=url=>fetch(url,{credentials:'omit',redirect:'error',cache:'force-cache',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(4000)});
 let response=await get(icon).catch(()=>null);
 if(!response?.ok && icon.startsWith('https://') && new URL(icon).origin!==location.origin)response=await get('/favicon.ico');
 if(!response?.ok||!response.body)return null;
 const reader=response.body.getReader();
 const parts=[];
 let size=0;
 for(;;){
 const {done,value}=await reader.read();
 if(done)break;
 size+=value.byteLength;
 if(size>262144){await reader.cancel();return null}
 parts.push(value);
 }
 const blob=new Blob(parts,{type:response.headers.get('content-type')||''});
 const src=URL.createObjectURL(blob);
 try{
 const image=new Image();
 image.src=src;
 await image.decode();
 const canvas=document.createElement('canvas');
 canvas.width=canvas.height=32;
 canvas.getContext('2d').drawImage(image,0,0,32,32);
 return canvas.toDataURL('image/png');
 }finally{URL.revokeObjectURL(src)}
 })()`;
}
