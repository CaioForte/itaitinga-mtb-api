/**
 * Consultas D1 estritamente somente leitura para inventário de anexos.
 * O chamador deve executar somente após validar explicitamente o ambiente e a sessão administrativa.
 * Não há endpoint, credenciais ou acesso a banco neste módulo.
 */
const READ_ONLY_SQL = Object.freeze({
  registrations: `
    SELECT r.event_id AS eventId,
           'INSCRICOES' AS module,
           'Inscrição-' || printf('%03d', CAST(r.registration_number AS INTEGER)) AS recordId,
           substr(d.object_key, 7) AS fileId,
           MIN(d.file_name) AS fileName,
           COUNT(*) AS linkCount,
           COUNT(DISTINCT d.registration_id) AS registrationCount
    FROM registration_documents d
    INNER JOIN registrations r ON r.id = d.registration_id
    WHERE r.event_id = ? AND d.object_key LIKE 'drive:%'
    GROUP BY r.event_id, CAST(r.registration_number AS INTEGER), d.object_key
    ORDER BY CAST(r.registration_number AS INTEGER), d.object_key
  `,
  expenses: `
    SELECT e.event_id AS eventId,
           'DESPESAS' AS module,
           'Despesa-' || printf('%03d', e.expense_number) AS recordId,
           a.drive_file_id AS fileId,
           a.file_name AS fileName
    FROM expense_payment_attachments a
    INNER JOIN expense_payments p ON p.id = a.payment_id
    INNER JOIN expenses e ON e.id = p.expense_id
    WHERE e.event_id = ?
    ORDER BY e.expense_number, p.created_at, a.created_at, a.drive_file_id
  `,
  sponsorships: `
    SELECT r.event_id AS eventId,
           'PATROCINIOS' AS module,
           'Patrocínio-' || printf('%03d', r.receipt_number) AS recordId,
           a.drive_file_id AS fileId,
           a.file_name AS fileName
    FROM sponsorship_receipt_attachments a
    INNER JOIN sponsorship_receipts r
      ON r.id = a.receipt_id AND r.event_id = a.event_id
    WHERE r.event_id = ?
    UNION ALL
    SELECT r.event_id AS eventId,
           'PATROCINIOS' AS module,
           'Patrocínio-' || printf('%03d', r.receipt_number) AS recordId,
           r.proof_file_id AS fileId,
           COALESCE(r.proof_file_name, 'comprovante legado') AS fileName
    FROM sponsorship_receipts r
    WHERE r.event_id = ? AND r.proof_file_id IS NOT NULL AND TRIM(r.proof_file_id) <> ''
  `,
  routes: `
    SELECT r.event_id AS eventId,
           'PERCURSO' AS module,
           'Percurso-' || r.id AS recordId,
           substr(r.gpx_object_key, 7) AS fileId,
           COALESCE(r.gpx_file_name, 'percurso.gpx') AS fileName
    FROM routes r
    WHERE r.event_id = ? AND r.gpx_object_key LIKE 'drive:%'
  `,
  checklist: `
    SELECT a.event_id AS eventId,
           'CHECKLIST' AS module,
           'Checklist-' || printf('%03d', a.checklist_id) ||
             '/Item-' || printf('%03d', a.checklist_item_id) AS recordId,
           substr(a.r2_key, 7) AS fileId,
           a.file_name AS fileName
    FROM checklist_attachments a
    INNER JOIN checklists c
      ON c.checklist_id = a.checklist_id AND c.event_id = a.event_id
    INNER JOIN checklist_items i
      ON i.checklist_item_id = a.checklist_item_id AND i.checklist_id = a.checklist_id
    WHERE a.event_id = ? AND a.r2_key LIKE 'drive:%'
  `
});

const MODULES = Object.freeze(["registrations", "expenses", "sponsorships", "routes", "checklist"]);
const REQUIRED_SCHEMA = Object.freeze({
  registrations:["id","event_id","registration_number"],
  registration_documents:["registration_id","object_key","file_name","created_at"],
  expenses:["id","event_id","expense_number"],
  expense_payments:["id","expense_id","created_at"],
  expense_payment_attachments:["payment_id","drive_file_id","file_name","created_at"],
  sponsorship_receipts:["id","event_id","receipt_number","proof_file_id","proof_file_name"],
  sponsorship_receipt_attachments:["receipt_id","event_id","drive_file_id","file_name","created_at"],
  routes:["id","event_id","gpx_object_key","gpx_file_name"],
  checklist_attachments:["event_id","checklist_id","checklist_item_id","r2_key","file_name"],
  checklists:["checklist_id","event_id"],
  checklist_items:["checklist_item_id","checklist_id"]
});

export function getAttachmentReconciliationSchemaRequirements() {
  return Object.freeze(Object.fromEntries(Object.entries(REQUIRED_SCHEMA).map(([table,columns]) => [table,Object.freeze(columns.slice())])));
}

/** Confere tabelas/colunas efetivamente presentes no D1 antes das consultas de inventário. */
export async function validateAttachmentReconciliationSchema(db) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("Conexão D1 inválida.");
  const missing = [];
  for (const [table,requiredColumns] of Object.entries(REQUIRED_SCHEMA)) {
    const result = await db.prepare("PRAGMA table_info(" + table + ")").all();
    if (!result || !Array.isArray(result.results)) throw new Error("Não foi possível validar o schema D1: " + table + ".");
    const actual = new Set(result.results.map(column => String(column.name || "")));
    const absent = requiredColumns.filter(column => !actual.has(column));
    if (absent.length) missing.push(table + " (" + absent.join(", ") + ")");
  }
  if (missing.length) throw new Error("Schema D1 incompatível com a reconciliação de anexos: " + missing.join("; "));
  return Object.freeze({valid:true,readOnly:true,tables:Object.keys(REQUIRED_SCHEMA).length});
}


export function getAttachmentReconciliationQueries() {
  return Object.freeze(Object.fromEntries(MODULES.map(name => [name, READ_ONLY_SQL[name]])));
}

/**
 * Executa as consultas via uma interface D1 compatível com prepare/bind/all.
 * Cada módulo é isolado: erro em qualquer consulta rejeita o inventário completo.
 * O retorno não é considerado relatório completo se houver consulta faltante.
 */
export async function collectD1AttachmentInventory(db, eventId) {
  const event = String(eventId ?? "").trim().toUpperCase();
  if (!event || !/^[A-Z0-9_-]{1,100}$/.test(event)) throw new TypeError("eventId inválido.");
  if (!db || typeof db.prepare !== "function") throw new TypeError("Conexão D1 inválida.");

  const links = [];
  const completedModules = [];
  for (const moduleName of MODULES) {
    const sql = READ_ONLY_SQL[moduleName];
    if (!/^\s*(SELECT|WITH)\b/i.test(sql) || /\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE)\b/i.test(sql)) {
      throw new Error("Consulta não somente leitura: " + moduleName);
    }
    const statement = db.prepare(sql);
    const result = moduleName === "sponsorships"
      ? await statement.bind(event, event).all()
      : await statement.bind(event).all();
    if (!result || !Array.isArray(result.results)) {
      throw new Error("Resposta D1 incompleta no módulo " + moduleName + ".");
    }
    for (const row of result.results) {
      const fileId = String(row.fileId ?? "").trim();
      if (!fileId) throw new Error("fileId vazio no inventário D1: " + moduleName + ".");
      links.push({
        eventId: String(row.eventId ?? "").trim().toUpperCase(),
        module: String(row.module ?? "").trim().toUpperCase(),
        recordId: String(row.recordId ?? "").trim(),
        fileId,
        fileName: String(row.fileName ?? "").trim(),
        duplicateLink: Number(row.linkCount || 0) > Number(row.registrationCount || 0)
      });
    }
    completedModules.push(moduleName);
  }
  if (completedModules.length !== MODULES.length) throw new Error("Inventário D1 incompleto.");
  return Object.freeze({
    eventId: event,
    source: "D1",
    readOnly: true,
    complete: true,
    completedModules: Object.freeze(completedModules),
    links: Object.freeze(links)
  });
}
