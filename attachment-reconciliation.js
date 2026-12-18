/**
 * Reconciliação pura entre vínculos D1 e inventário previamente coletado do Drive.
 * Não acessa D1, Google Drive, rede ou APIs. Não executa reparos.
 *
 * d1Links: { eventId, module, recordId, fileId, fileName? }
 * driveFiles: { eventId, module, recordId, fileId, fileName?, trashed? }
 */
export const ATTACHMENT_RECONCILIATION_STATUSES = Object.freeze({
  OK: "OK",
  D1_LINK_WITHOUT_DRIVE_FILE: "D1_LINK_WITHOUT_DRIVE_FILE",
  DRIVE_FILE_WITHOUT_D1_LINK: "DRIVE_FILE_WITHOUT_D1_LINK",
  DUPLICATE_LINK: "DUPLICATE_LINK",
  DUPLICATE_DRIVE_FILE: "DUPLICATE_DRIVE_FILE",
  WRONG_FOLDER: "WRONG_FOLDER",
  INVALID_REFERENCE: "INVALID_REFERENCE"
});

const clean = (value) => String(value ?? "").trim();
const key = (item) => [clean(item.eventId).toUpperCase(), clean(item.module).toUpperCase(),
  clean(item.recordId), clean(item.fileId)].join("|");
const identity = (item) => [clean(item.eventId).toUpperCase(), clean(item.module).toUpperCase(),
  clean(item.recordId)].join("|");

/**
 * Recebe apenas o inventário de um evento, coletado por um processo externo e somente leitura.
 * O filtro por evento é intencional: referências de outro evento são inválidas e nunca cruzadas.
 */
export function reconcileAttachmentInventory({ eventId, d1Links = [], driveFiles = [] } = {}) {
  const targetEvent = clean(eventId).toUpperCase();
  if (!targetEvent) throw new TypeError("eventId é obrigatório.");
  if (!Array.isArray(d1Links) || !Array.isArray(driveFiles)) {
    throw new TypeError("d1Links e driveFiles precisam ser arrays.");
  }

  const report = [];
  const validD1 = [];
  const validDrive = [];

  const validate = (item, source) => {
    const normalized = {
      eventId: clean(item?.eventId).toUpperCase(),
      module: clean(item?.module).toUpperCase(),
      recordId: clean(item?.recordId),
      fileId: clean(item?.fileId),
      fileName: clean(item?.fileName),
      duplicateLink: item?.duplicateLink === true
    };
    if (!normalized.eventId || !normalized.module || !normalized.recordId || !normalized.fileId) {
      report.push({ eventId: targetEvent, module: normalized.module || null,
        recordId: normalized.recordId || null, fileId: normalized.fileId || null,
        status: ATTACHMENT_RECONCILIATION_STATUSES.INVALID_REFERENCE,
        details: source + ": referência incompleta." });
      return null;
    }
    if (normalized.eventId !== targetEvent) {
      report.push({ ...normalized, status: ATTACHMENT_RECONCILIATION_STATUSES.INVALID_REFERENCE,
        details: source + ": referência pertence a outro evento; não foi comparada." });
      return null;
    }
    return normalized;
  };

  for (const item of d1Links) {
    const value = validate(item, "D1");
    if (value) validD1.push(value);
  }
  for (const item of driveFiles) {
    if (item?.trashed === true) continue;
    const value = validate(item, "Drive");
    if (value) validDrive.push(value);
  }

  const d1Counts = new Map();
  const driveCounts = new Map();
  for (const item of validD1) d1Counts.set(key(item), (d1Counts.get(key(item)) || 0) + 1);
  for (const item of validDrive) driveCounts.set(key(item), (driveCounts.get(key(item)) || 0) + 1);

  const driveByFile = new Map();
  for (const item of validDrive) {
    const list = driveByFile.get(item.fileId) || [];
    list.push(item);
    driveByFile.set(item.fileId, list);
  }
  const d1ByFile = new Map();
  for (const item of validD1) {
    const list = d1ByFile.get(item.fileId) || [];
    list.push(item);
    d1ByFile.set(item.fileId, list);
  }

  for (const item of validD1) {
    const count = d1Counts.get(key(item));
    const matchingDrive = driveByFile.get(item.fileId) || [];
    let status = ATTACHMENT_RECONCILIATION_STATUSES.OK;
    let details = "Vínculo D1 corresponde a um arquivo ativo na pasta esperada.";
    if (count > 1 || item.duplicateLink) {
      status = ATTACHMENT_RECONCILIATION_STATUSES.DUPLICATE_LINK;
      details = "O mesmo vínculo aparece mais de uma vez no inventário D1 para o mesmo registro; vínculos compartilhados entre atletas da mesma dupla foram consolidados." ;
    } else if (!matchingDrive.length) {
      status = ATTACHMENT_RECONCILIATION_STATUSES.D1_LINK_WITHOUT_DRIVE_FILE;
      details = "D1 referencia um arquivo não encontrado no inventário ativo do Drive.";
    } else if (!matchingDrive.some(file => key(file) === key(item))) {
      status = ATTACHMENT_RECONCILIATION_STATUSES.WRONG_FOLDER;
      details = "O fileId existe no Drive, mas está associado a outro evento, módulo ou registro.";
    } else if ((driveCounts.get(key(item)) || 0) > 1) {
      status = ATTACHMENT_RECONCILIATION_STATUSES.DUPLICATE_DRIVE_FILE;
      details = "O mesmo arquivo aparece repetido na pasta esperada.";
    }
    report.push({ ...item, status, details });
  }

  for (const item of validDrive) {
    if (d1ByFile.has(item.fileId)) continue;
    report.push({ ...item, status: ATTACHMENT_RECONCILIATION_STATUSES.DRIVE_FILE_WITHOUT_D1_LINK,
      details: "Arquivo ativo encontrado na pasta, sem vínculo correspondente no D1." });
  }

  const counts = report.reduce((acc, item) => {
    acc[item.status] = (acc[item.status] || 0) + 1;
    return acc;
  }, {});
  return Object.freeze({
    eventId: targetEvent,
    generatedAt: null,
    readOnly: true,
    repairPerformed: false,
    summary: Object.freeze(counts),
    items: Object.freeze(report)
  });
}
