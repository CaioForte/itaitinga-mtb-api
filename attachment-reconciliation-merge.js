/**
 * Junta inventários D1 e Google Drive sem acessar serviços externos.
 * Pastas ausentes só equivalem a módulo vazio quando D1 também não possui links.
 * Qualquer outra incompletude interrompe a reconciliação.
 */
import { reconcileAttachmentInventory } from "./attachment-reconciliation.js";

const MODULES = Object.freeze(["INSCRICOES", "DESPESAS", "PATROCINIOS", "PERCURSO", "CHECKLIST"]);
const cleanEvent = value => String(value ?? "").trim().toUpperCase();

export function mergeAttachmentInventories(d1Inventory, driveInventory, eventId) {
  const event = cleanEvent(eventId);
  if (!event || !/^[A-Z0-9_-]{1,100}$/.test(event)) {
    throw new TypeError("Evento inválido para reconciliação.");
  }
  if (!d1Inventory || d1Inventory.source !== "D1" || d1Inventory.readOnly !== true ||
      d1Inventory.complete !== true || cleanEvent(d1Inventory.eventId) !== event ||
      !Array.isArray(d1Inventory.links)) {
    throw new Error("Inventário D1 ausente, incompleto ou incompatível com o evento.");
  }
  if (!driveInventory || driveInventory.source !== "DRIVE_PRODUCAO" ||
      driveInventory.readOnly !== true || cleanEvent(driveInventory.eventId) !== event ||
      !Array.isArray(driveInventory.driveFiles) || !driveInventory.modules) {
    throw new Error("Inventário Drive ausente ou incompatível com o evento.");
  }

  const linksByModule = new Map(MODULES.map(module => [module, 0]));
  for (const link of d1Inventory.links) {
    const module = String(link?.module ?? "").trim().toUpperCase();
    if (!linksByModule.has(module) || cleanEvent(link?.eventId) !== event) {
      throw new Error("Inventário D1 contém módulo ou evento inesperado.");
    }
    linksByModule.set(module, linksByModule.get(module) + 1);
  }

  if (typeof driveInventory.complete !== "boolean") {
    throw new Error("Inventário Drive sem indicador de completude.");
  }
  const missingModules = [];
  for (const module of MODULES) {
    const status = driveInventory.modules[module];
    if (!status || status.complete !== true) {
      const reason = String(status?.reason ?? "");
      const missingFolder = reason === "Pasta do módulo ausente." ||
        reason === "Pasta do evento ausente.";
      if (!missingFolder || linksByModule.get(module) > 0) {
        throw new Error("Inventário Drive incompleto no módulo " + module + ".");
      }
      missingModules.push(module);
    }
  }

  if ((driveInventory.complete === true) !== (missingModules.length === 0)) {
    throw new Error("Indicador geral de completude do Drive não corresponde aos módulos.");
  }

  const result = reconcileAttachmentInventory({
    eventId: event,
    d1Links: d1Inventory.links,
    driveFiles: driveInventory.driveFiles
  });

  return Object.freeze({
    ...result,
    complete: true,
    source: "D1+DRIVE_PRODUCAO",
    missingEmptyModules: Object.freeze(missingModules),
    driveAnomalies: Object.freeze(Array.isArray(driveInventory.anomalies) ? driveInventory.anomalies.slice() : []),
    driveTotals: driveInventory.totals || null
  });
}
