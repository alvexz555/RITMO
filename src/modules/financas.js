/* RITMO · economia e loja (movido do monolito; criações viraram funções oficiais) */
import { DAY, $, uid } from '../utils/index.js';
import { state, runtime } from '../core/context.js';
import { save, toast } from '../storage/state.js';

/* =========================================================
   ECONOMIA
========================================================= */

function walletBalance(){
  return state.transactions.reduce((sum,t)=>
    sum+(t.type==="in"?t.value:-t.value),0);
}

/* Função oficial de criação (M3): formulário e, depois, IA com confirmação.
   Mesma regra: valor inteiro positivo, saída não passa do saldo. */
function createTransaction({title,value,type}={}){
  title=String(title||"").trim();
  value=Math.floor(Number(value));
  if(!title||!Number.isFinite(value)||value<=0)return null;
  if(type==="out"&&value>walletBalance()){
    toast("Saldo insuficiente.");
    return null;
  }
  const tx={id:uid(),title,value,type,date:DAY(),system:false};
  state.transactions.push(tx);
  save();runtime.renderFinance();toast("Movimentação registrada.");
  return tx;
}

$("transactionForm").addEventListener("submit",e=>{
  e.preventDefault();
  const tx=createTransaction({
    title:$("transactionTitle").value,
    value:$("transactionValue").value,
    type:$("transactionType").value
  });
  if(!tx)return;
  e.target.reset();
});

function deleteTransaction(id){
  const tx=state.transactions.find(t=>t.id===id);
  if(!tx||tx.system){
    toast("Movimentações automáticas não podem ser removidas.");
    return;
  }
  runtime.confirm("Excluir movimentação?","O saldo será recalculado após a exclusão.",()=>{
    state.transactions=state.transactions.filter(t=>t.id!==id);
    save();runtime.renderFinance();toast("Movimentação excluída.");
  });
}

/* =========================================================
   LOJA E RECOMPENSAS
========================================================= */

/* Função oficial de criação (M3). Mesma regra do handler original. */
function createReward({name,price}={}){
  name=String(name||"").trim();
  price=Math.floor(Number(price));
  if(!name||!Number.isFinite(price)||price<1)return null;
  const reward={id:uid(),name,price,icon:"🎁"};
  state.rewards.push(reward);
  save();runtime.renderShop();toast("Recompensa adicionada.");
  return reward;
}

$("rewardForm").addEventListener("submit",e=>{
  e.preventDefault();
  const reward=createReward({
    name:$("rewardName").value,
    price:$("rewardPrice").value
  });
  if(!reward)return;
  e.target.reset();
});

function buyReward(id){
  const reward=state.rewards.find(r=>r.id===id);
  if(!reward)return;
  if(walletBalance()<reward.price){
    toast("Você ainda não tem Microcoins suficientes.");
    return;
  }

  runtime.confirm("Comprar recompensa?",`${reward.name} custa ${reward.price} Microcoins.`,()=>{
    state.transactions.push({
      id:uid(),type:"out",title:"Loja: "+reward.name,
      value:reward.price,date:DAY(),system:true
    });
    state.purchases.push({
      id:uid(),rewardId:reward.id,name:reward.name,
      price:reward.price,date:DAY()
    });
    state.history.unshift({
      id:uid(),date:DAY(),type:"purchase",
      text:"Resgatou: "+reward.name,value:reward.price
    });
    save();runtime.renderAll();toast("Recompensa resgatada.");
  });
}

export { walletBalance, createTransaction, deleteTransaction, createReward, buyReward };
