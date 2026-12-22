// Recursive descent over a deliberately small, numeric grammar. No property
// access, JS compilation, implicit conversions, assignment or user functions.
const functions={min:[2,Math.min],max:[2,Math.max],abs:[1,Math.abs],sqrt:[1,Math.sqrt],
  clamp:[3,(x,a,b)=>a<=b?Math.max(a,Math.min(b,x)):NaN]};
export function formula(source,names){
  const reject=()=>{throw Error('RULE_FORMULA');};
  if(typeof source!=='string'||!source.trim()||source.length>256)reject();
  const tokens=source.match(/[0-9]+(?:\.[0-9]+)?|\.[0-9]+|[a-zA-Z][a-zA-Z0-9_]*|[^\s]/g);
  if(tokens.length>96)reject();
  let i=0;
  const take=x=>tokens[i]===x&&++i;
  function atom(depth){
    if(depth>16)reject();
    if(take('-')){const f=atom(depth+1);return env=>-f(env);}
    if(take('(')){const f=sum(depth+1);if(!take(')'))reject();return f;}
    const name=tokens[i++];
    if(/^[.0-9]/.test(name)&&Number.isFinite(Number(name)))return ()=>Number(name);
    if(Object.hasOwn(functions,name)){
      const [arity,fn]=functions[name],args=[ ];if(!take('('))reject();
      for(let n=0;n<arity;n++){if(n&&!take(','))reject();args.push(sum(depth+1));}
      if(!take(')'))reject();
      return env=>checked(fn(...args.map(f=>f(env))));
    }
    if(!names.includes(name))reject();
    return env=>checked(env[name]);
  }
  function product(depth){
    let f=atom(depth);
    while(['*','/'].includes(tokens[i])){
      const left=f,op=tokens[i++],right=atom(depth);
      f=env=>checked(op==='*'?left(env)*right(env):left(env)/right(env));
    }
    return f;
  }
  function sum(depth){
    let f=product(depth);
    while(['+','-'].includes(tokens[i])){
      const left=f,op=tokens[i++],right=product(depth);
      f=env=>checked(op==='+'?left(env)+right(env):left(env)-right(env));
    }
    return f;
  }
  function checked(n){if(!Number.isFinite(n))reject();return n;}
  const evaluate=sum(0);
  if(i!==tokens.length)reject();
  return env=>{try{return checked(evaluate(env));}catch{return null;}};
}
