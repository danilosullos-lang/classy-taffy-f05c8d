const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync('assets/engine/account-ui.js','utf8');
assert.match(source,/expectedRevision/,'cloud saves must include a revision precondition');
assert.match(source,/character_revision_conflict/,'stale cloud saves must be reported as conflicts');
assert.match(source,/new:/,'the account panel must expose empty character slots');
assert.match(source,/api\\.saveCharacter/,'the panel must use the authenticated character API');
assert.match(source,/AetheriaGameBridge\\.getSave/,'the panel must read the existing local game save');
assert.match(source,/AetheriaGameBridge\\.applySave/,'restore must use the existing game save bridge');
assert.match(source,/24 KB/,'oversized cloud saves must be reported without replacing local progress');
assert.match(source,/AetheriaCloudSyncQueue\\.CloudSyncQueue/,'automatic sync must use the tested serialized queue');
assert.match(source,/assets\\/engine\\/cloud-sync-queue\\.js/,'the queue module must be loaded by the existing account UI');
assert.doesNotMatch(source,/aetheria\\.cloud\\.(?:autosync|pending)\\.v1/,'legacy profile-wide sync keys must not be reused across accounts');
assert.match(source,/Math\\.imul/,'pending sync checkpoints must use a compact fingerprint instead of copying the full save');
assert.match(source,/return false;\\}\\}/,'pending marker storage failures must stop automatic sync safely');
assert.match(source,/cloud_sync_checkpoint_mismatch/,'a pending sync must reject changed cloud revisions');
assert.match(source,/autoSync\\.checked=false/,'automatic sync must be disabled after a blocked save');
assert.match(source,/queue\\.resume\\(\\{schedule:false\\}\\)/,'a matching baseline must resume without overwriting cloud data');
assert.match(source,/queue\\.pause\\(\\)/,'automatic sync must be cancellable and pause on logout');
assert.match(source,/delay:1600/,'automatic sync must debounce frequent local saves');
assert.match(source,/window\\.save=function\\(force,options\\)/,'the existing local save must notify the optional cloud queue');
assert.match(source,/if\\(result===true&&!\\(options&&options\\.skipCloudSync\\)\\)scheduleCloudSync\\(\\)/,'cloud sync must only be scheduled after the local save explicitly succeeds');
assert.match(source,/aetheria\\.cloud\\.autosync\\.v2:/,'automatic-sync preference must be scoped to the authenticated account');
assert.match(source,/aetheria\\.cloud\\.pending\\.v2:/,'pending checkpoints must be isolated per account');
assert.match(source,/api\\.accountId/,'cloud queue must require the server-returned account identity');
assert.match(source,/never import them into an account-scoped queue/,'legacy profile-wide checkpoints must not leak into another account');
assert.match(source,/cloud_account_changed_during_save/,'a late save response must not mutate the newly selected account UI');
assert.match(source,/cloudSaveInFlight\\.generation!==generation/,'a save still in flight from a prior login/logout generation must not be reused as the current session save');
assert.match(source,/cloud_save_from_prior_session_in_flight/,'a new session must receive an explicit retryable conflict while a prior session save is still settling');
assert.match(source,/let listRequestSequence=0,sessionGeneration=0/,'session transitions must advance a generation for in-flight save responses');
assert.match(source,/generation!==sessionGeneration\\|\\|accountId!==api\\.accountId/,'late cloud save responses from an earlier login/logout generation must not mutate the current session UI');
assert.match(source,/if\\(accountId!==api\\.accountId\\)return \\[\\]/,'late character-list responses from a previous account must be ignored');
assert.match(source,/baselineAccountId/,'the cloud baseline must remember which account was reconciled');
assert.match(source,/baselineAccountId!==accountId/,'automatic saves must reject a baseline from a different account');
assert.match(source,/baselineAccountId!==api\\.accountId/,'local save notifications must wait until the active account list is reconciled');
assert.match(source,/if\\(!automatic\\)queue\\.cancelPending\\(\\)/,'a manual save must cancel its already-committed debounce checkpoint');
assert.match(source,/let listRequestSequence=0/,'character-list requests must have a monotonic generation');
assert.match(source,/const requestSequence=\\+\\+listRequestSequence/,'each character-list request must supersede older requests');
assert.match(source,/if\\(requestSequence!==listRequestSequence\\)return \\[\\]/,'out-of-order successful list responses must be ignored');
assert.match(source,/if\\(accountId!==api\\.accountId\\|\\|requestSequence!==listRequestSequence\\)return \\[\\]/,'out-of-order failures must not overwrite current account status');
assert.match(source,/function invalidateListRequests\\(\\)\\{listRequestSequence\\+\\+;sessionGeneration\\+\\+;\\}/,'session transitions must invalidate list requests and advance the save-session generation');
assert.equal((source.match(/invalidateListRequests\\(\\);/g)||[]).length,3,'login, registration and logout must each invalidate pending list requests');
console.log('Aetheria account UI: revision-safe slots, account-isolated checkpoints and account-bound baseline passed.');


// Behavioral regression: a save from an old session must not update the UI
// after the same account logs in again. Exercise the real account UI closure.
const vm=require('node:vm');
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
class Element{
  constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.style={};this.attributes={};this.listeners={};this.value='';this.disabled=false;this.checked=false;this.textContent='';this.parentElement=null;}
  setAttribute(k,v){this.attributes[k]=String(v);if(k==='value')this.value=String(v);if(k==='id')this.id=String(v);}
  appendChild(child){child.parentElement=this;this.children.push(child);return child;}
  replaceChildren(...children){this.children=[];children.forEach(child=>this.appendChild(child));}
  addEventListener(name,fn){this.listeners[name]=fn;}
  get options(){return this.children.filter(child=>child.tagName==='option');}
  get selectedOptions(){const options=this.options;const selected=options.find(option=>option.value===this.value);return selected?[selected]:(options.length?[options[0]]:[]);}
  set className(value){this._className=value;}
  get className(){return this._className||'';}
}
(async()=>{
  const elements=[];
  const body=new Element('body'),head=new Element('head'),goParent=new Element('div'),go=new Element('button');
  goParent.appendChild(go);
  const document={body,head,createElement(tag){const node=new Element(tag);elements.push(node);return node;},getElementById(id){return id==='go'?go:null;}};
  const storage=new Map();
  const localStorage={getItem:key=>storage.has(key)?storage.get(key):null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key)};
  const first=deferred();let saveCalls=0;let loggedIn=false;
  const api={
    accountId:'',get authenticated(){return loggedIn;},
    async login(){loggedIn=true;this.accountId='11111111-1111-4111-8111-111111111111';},
    async register(){return this.login();},
    logout(){loggedIn=false;this.accountId='';},
    async listCharacters(){return [{id:'char-1',slot:0,name:'Teste',level:8,classId:'warrior',revision:4,data:{sv:{name:'Teste',lv:8},inv:[],v:1}}];},
    saveCharacter(character){saveCalls++;if(saveCalls===1)return first.promise;return Promise.resolve({id:'char-1',slot:0,name:'Teste',level:8,classId:'warrior',revision:5,data:character.data});}
  };
  const window={AetheriaAccount:{create:()=>api},AetheriaCloudSyncQueue:require('../assets/engine/cloud-sync-queue.cjs'),AetheriaGameBridge:{getSave:()=>({v:1,sv:{name:'Teste',lv:8},inv:[]}),applySave(){}}};
  // Load the actual queue source in the same browser-like context.
  const queueSource=fs.readFileSync('assets/engine/cloud-sync-queue.js','utf8');
  vm.runInNewContext(queueSource,{window,globalThis:window,setTimeout,clearTimeout,console});
  const context={window,document,localStorage,console,confirm:()=>true,Promise,Set,Map,Array,Object,Number,String,Math,JSON,Error,RegExp};
  vm.runInNewContext(source,context);
  const buttons=elements.filter(node=>node.tagName==='button');
  const byLabel=label=>{const found=buttons.find(node=>node.textContent===label);assert.ok(found,'missing UI button '+label);return found;};
  const login=byLabel('Entrar'),logout=byLabel('Sair'),save=byLabel('Salvar na nuvem');
  await login.onclick();
  const select=elements.find(node=>node.tagName==='select');
  assert.ok(select&&select.selectedOptions.length,'account list must select the existing character');
  const initial=select.selectedOptions[0];
  assert.equal(initial.dataset.revision,'4');
  await save.onclick();
  assert.equal(saveCalls,1,'first session must start exactly one pending HTTP save');
  logout.onclick();
  await login.onclick();
  assert.equal(api.accountId,'11111111-1111-4111-8111-111111111111','test must log back into the same account');
  assert.equal(select.selectedOptions[0].dataset.revision,'4','new session must retain its freshly listed revision');
  await save.onclick();
  assert.equal(saveCalls,1,'new session must not reuse or duplicate the old in-flight HTTP request');
  assert.match(elements.find(node=>node.tagName==='p'&&node.textContent.includes('Conflito de revisão')).textContent,/Conflito de revisão/);
  first.resolve({id:'char-1',slot:0,name:'Teste',level:8,classId:'warrior',revision:5,data:{v:1,sv:{name:'old response'},inv:[]}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(select.selectedOptions[0].dataset.revision,'4','late old-session response must not advance the new session revision');
  assert.doesNotMatch(elements.find(node=>node.tagName==='p'&&node.textContent.startsWith('Save sincronizado')).textContent,/Save sincronizado/,'late response must not publish a success status into the new session');
  await save.onclick();
  assert.equal(saveCalls,2,'a fresh save must be allowed after the old request settles');
  assert.equal(select.selectedOptions[0].dataset.revision,'5','fresh session save must update the revision normally');
  console.log('Aetheria account UI: deferred old-session response isolation passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
