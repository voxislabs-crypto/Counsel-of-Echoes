console.log("Node",process.version,"Undici",process.versions.undici);
for (const url of ["https://openrouter.ai/api/v1/models","https://api.groq.com/openai/v1/models"]) {
  for (let i=0;i<3;i++) {
    try { const r=await fetch(url,{headers:{Connection:"close"}}); console.log(url,i,"HTTP",r.status); await r.arrayBuffer(); }
    catch(e) { let c=e; while(c){console.log(url,i,c.name,c.message,c.code??"");c=c.cause;} }
  }
}