import assert from 'node:assert/strict';
import { createCharactersHandler } from '../api/characters.js';

const USER_ID='00000000-0000-4000-8000-000000000001';
const CHARACTER_ID='10000000-0000-4000-8000-000000000001';
const valid={
  slot:0,name:'Aventureiro',race:'human',classId:'guerreiro',level:1,mapId:'talking_island',
  position:{x:10,y:0,z:20},vitals:{hp:100,mp:50},data:{xp:0},expectedRevision:0
};

function makeSql(runTransaction){
  function sql(strings,...values){
    return {
      text:strings.reduce((out,part,index)=>out+part+(index<values.length?'$'+(index+1):''),''),
      values
    };
  }
  sql.transaction=runTransaction;
  return sql;
}
function response(){
  return {
    statusCode:200,headers:{},body:null,
    status(code){this.statusCode=code;return this;},
    setHeader(name,value){this.headers[name]=value;return this;},
    end(body){this.body=JSON.parse(body);}
  };
}
async function invoke(handler,{method='GET',body,authenticate=async()=>({id:USER_ID})}={}){
  const res=response();
  const req={method,headers:{},body};
  await handler(req,res);
  return res;
}

let transactionCalls=[];
let sql=makeSql(async queries=>{
  transactionCalls.push(queries);
  return [[{set_config:USER_ID}],[{id:CHARACTER_ID,slot:0,name:'Aventureiro',revision:1}]];
});
let handler=createCharactersHandler({getDb:()=>sql,authenticate:async()=>({id:USER_ID})});
let res=await invoke(handler);
assert.equal(res.statusCode,200);
assert.deepEqual(res.body.characters,[{id:CHARACTER_ID,slot:0,name:'Aventureiro',revision:1}]);
assert.equal(transactionCalls.length,1);
assert.equal(transactionCalls[0].length,2,'GET must run identity setup and character query in one transaction');
assert.match(transactionCalls[0][0].text,/set_config\('app\.user_id'/);
assert.match(transactionCalls[0][1].text,/WHERE user_id = \$1/);
assert.deepEqual(transactionCalls[0][1].values,[USER_ID]);

transactionCalls=[];
sql=makeSql(async queries=>{
  transactionCalls.push(queries);
  return [[{set_config:USER_ID}],[{id:CHARACTER_ID,slot:0,name:'Aventureiro',revision:1}]];
});
handler=createCharactersHandler({getDb:()=>sql,authenticate:async()=>({id:USER_ID})});
res=await invoke(handler,{method:'PUT',body:valid});
assert.equal(res.statusCode,200);
assert.equal(res.body.character.revision,1);
assert.equal(transactionCalls[0].length,2);
assert.match(transactionCalls[0][1].text,/ON CONFLICT \(user_id,slot\) DO NOTHING/);
assert.equal(transactionCalls[0][1].values[0],USER_ID);

sql=makeSql(async()=>[[{set_config:USER_ID}],[]]);
handler=createCharactersHandler({getDb:()=>sql,authenticate:async()=>({id:USER_ID})});
res=await invoke(handler,{method:'PUT',body:{...valid,id:CHARACTER_ID,expectedRevision:7}});
assert.equal(res.statusCode,409);
assert.equal(res.body.error,'character_revision_conflict');

sql=makeSql(async()=>{throw Object.assign(new Error('duplicate key'),{code:'23505'});});
handler=createCharactersHandler({getDb:()=>sql,authenticate:async()=>({id:USER_ID})});
res=await invoke(handler,{method:'PUT',body:{...valid,name:'OutroNome'}});
assert.equal(res.statusCode,409,'unique name/slot races must be surfaced as a client conflict');
assert.equal(res.body.error,'character_conflict');

handler=createCharactersHandler({getDb:()=>sql,authenticate:async()=>({id:USER_ID})});
res=await invoke(handler,{method:'PUT',body:{...valid,expectedRevision:1}});
assert.equal(res.statusCode,400,'create requests must not use a non-zero revision');

handler=createCharactersHandler({getDb:()=>sql,authenticate:async()=>{throw Object.assign(new Error('unauthorized'),{status:401});}});
res=await invoke(handler);
assert.equal(res.statusCode,401);
assert.equal(res.body.error,'unauthorized');

handler=createCharactersHandler({getDb:()=>sql,authenticate:async()=>({id:USER_ID})});
res=await invoke(handler,{method:'DELETE'});
assert.equal(res.statusCode,405);
assert.equal(res.body.error,'method_not_allowed');
assert.equal(res.headers.Allow,'GET, PUT');

console.log('Aetheria characters API: GET/PUT RLS transaction, create, stale revision, unique conflicts, authentication and method guard passed.');
