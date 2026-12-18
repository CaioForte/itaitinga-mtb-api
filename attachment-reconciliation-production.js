/**
 * Orquestra a reconciliação estritamente no Worker PRODUCAO.
 * Executa somente SELECT no D1 e uma ação GAS de inventário somente leitura.
 */
import { collectD1AttachmentInventory, validateAttachmentReconciliationSchema } from "./attachment-reconciliation-d1.js";
import { mergeAttachmentInventories } from "./attachment-reconciliation-merge.js";

function validarUrlAppsScript(value) {
  let url;
  try { url = new URL(String(value || "")); } catch (_) { throw new Error("URL do Apps Script PRODUCAO inválida."); }
  if (url.protocol !== "https:" || url.hostname !== "script.google.com" ||
      !/^\/macros\/s\/[^/]+\/exec$/.test(url.pathname)) {
    throw new Error("GAS_WEBAPP_URL precisa apontar para um Web App do Apps Script.");
  }
  return url.toString();
}

export async function reconcileAttachmentsForProduction(env, eventId, fetchImpl = fetch) {
  if (!env || env.APP_ENV !== "PRODUCAO" || env.ATTACHMENT_RECONCILIATION_ENABLED !== "true") {
    throw new Error("Reconciliação disponível somente no Worker PRODUCAO explicitamente habilitado.");
  }
  if (!env.DB || typeof env.DB.prepare !== "function") throw new Error("Binding D1 PRODUCAO não configurado.");
  if (!env.GAS_UPLOAD_SECRET) throw new Error("Segredo de integração PRODUCAO não configurado.");
  const gasUrl = validarUrlAppsScript(env.GAS_WEBAPP_URL);
  await validateAttachmentReconciliationSchema(env.DB);
  const d1Inventory = await collectD1AttachmentInventory(env.DB,eventId);
  const upstream = await fetchImpl(gasUrl,{
    method:"POST",
    headers:{"Content-Type":"text/plain;charset=utf-8"},
    body:JSON.stringify({
      action:"reconcileAttachmentInventoryWorker",
      internalSecret:env.GAS_UPLOAD_SECRET,
      evento:String(eventId).trim().toUpperCase()
    }),
    redirect:"follow"
  });
  const raw = await upstream.text();
  let envelope;
  try { envelope = JSON.parse(raw); } catch (_) { throw new Error("Apps Script PRODUCAO retornou resposta inválida; inventário Drive não confirmado."); }
  if (!upstream.ok || envelope?.sucesso !== true || !envelope?.dados) {
    throw new Error(String(envelope?.mensagem || "Apps Script PRODUCAO não confirmou o inventário Drive."));
  }
  const report = mergeAttachmentInventories(d1Inventory,envelope.dados,eventId);
  return Object.freeze({
    ...report,
    generatedAt:new Date().toISOString(),
    readOnly:true,
    repairPerformed:false
  });
}
