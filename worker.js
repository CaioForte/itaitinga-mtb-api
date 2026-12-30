import { reconcileAttachmentsForProduction } from "./attachment-reconciliation-production.js";



const ALLOWED_ORIGINS = new Set([
  "https://itaitinga-mtb-inscricoes.pages.dev",
  "https://adm.itaitingamtbrace.workers.dev"
]);

const PRIVACY_POLICY_VERSION = "2026-12-17-v1";

const CORS_HEADERS = {
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Expose-Headers": "Content-Disposition, Server-Timing"
};



const ITERATIONS = 100000;

const SESSION_DURATION = 21600;

const VALOR_INSCRICAO_PADRAO = 80;



function resposta(dados, status = 200) {

  return new Response(JSON.stringify(dados), {

    status,

    headers: {

      ...CORS_HEADERS,

      "Content-Type": "application/json; charset=utf-8"

    }

  });

}



function bytesParaHex(bytes) {

  return Array.from(bytes)

    .map(b => b.toString(16).padStart(2, "0"))

    .join("");

}



function hexParaBytes(hex) {

  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {

    throw new Error("Formato hexadecimal inválido.");

  }



  const bytes = new Uint8Array(hex.length / 2);



  for (let i = 0; i < bytes.length; i++) {

    bytes[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);

  }



  return bytes;

}



async function gerarHashSenha(senha, salt) {

  const chave = await crypto.subtle.importKey(

    "raw",

    new TextEncoder().encode(senha),

    "PBKDF2",

    false,

    ["deriveBits"]

  );



  const resultado = await crypto.subtle.deriveBits(

    {

      name: "PBKDF2",

      salt,

      iterations: ITERATIONS,

      hash: "SHA-256"

    },

    chave,

    256

  );



  return bytesParaHex(new Uint8Array(resultado));

}



async function gerarHashToken(token) {

  const resultado = await crypto.subtle.digest(

    "SHA-256",

    new TextEncoder().encode(token)

  );



  return bytesParaHex(new Uint8Array(resultado));

}



function compararHashes(a, b) {

  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {

    return false;

  }



  let diferenca = 0;



  for (let i = 0; i < a.length; i++) {

    diferenca |= a.charCodeAt(i) ^ b.charCodeAt(i);

  }



  return diferenca === 0;

}



let colunaAcessoRetiradaKitsPronta = false;

async function garantirColunaAcessoRetiradaKits(env) {
  if (colunaAcessoRetiradaKitsPronta) return;
  const colunas = await env.DB.prepare("PRAGMA table_info(admins)").all();
  if (!(colunas.results || []).some(coluna => coluna.name === "kit_pickup_only")) {
    try {
      await env.DB.prepare("ALTER TABLE admins ADD COLUMN kit_pickup_only INTEGER NOT NULL DEFAULT 0").run();
    } catch (erro) {
      const atualizadas = await env.DB.prepare("PRAGMA table_info(admins)").all();
      if (!(atualizadas.results || []).some(coluna => coluna.name === "kit_pickup_only")) throw erro;
    }
  }
  colunaAcessoRetiradaKitsPronta = true;
}

async function validarSessao(token, env) {

  if (!token || typeof token !== "string") return null;



  const tokenHash = await gerarHashToken(token);

  const agora = Math.floor(Date.now() / 1000);



  return await env.DB.prepare(`

    SELECT a.id, a.name, a.email, COALESCE(a.is_superadmin, 0) AS is_superadmin, COALESCE(a.kit_pickup_only, 0) AS kit_pickup_only

    FROM sessions s

    INNER JOIN admins a ON a.id = s.admin_id

    WHERE s.token_hash = ?

      AND s.expires_at > ?

      AND a.active = 1

    LIMIT 1

  `).bind(tokenHash, agora).first();

}



async function obterEventosPermitidos(admin, env) {
  if (Number(admin.is_superadmin || 0) === 1) {
    const r = await env.DB.prepare(`SELECT id, name, type, active FROM events WHERE active = 1 ORDER BY name`).all();
    return r.results || [];
  }
  const r = await env.DB.prepare(`
    SELECT e.id, e.name, e.type, e.active
    FROM admin_event_access a INNER JOIN events e ON e.id = a.event_id
    WHERE a.admin_id = ? AND e.active = 1 ORDER BY e.name
  `).bind(admin.id).all();
  return r.results || [];
}


async function verificarBloqueioLogin(request, env) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) return { response: resposta({ sucesso: false, mensagem: "Não foi possível validar a origem do login. Tente novamente." }, 503) };
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
    const ipHash = bytesParaHex(new Uint8Array(digest));
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS public_api_rate_limits (
        route_key TEXT NOT NULL,
        ip_hash TEXT NOT NULL,
        window_started_at INTEGER NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        blocked_until INTEGER,
        last_seen_at INTEGER NOT NULL,
        PRIMARY KEY (route_key, ip_hash)
      )
    `).run();
    const agora = Date.now();
    const registro = await env.DB.prepare(
      "SELECT blocked_until FROM public_api_rate_limits WHERE route_key = ? AND ip_hash = ? LIMIT 1"
    ).bind("admin-login", ipHash).first();
    if (Number(registro?.blocked_until || 0) > agora) {
      const segundos = Math.max(1, Math.ceil((Number(registro.blocked_until) - agora) / 1000));
      const response = resposta({ sucesso: false, mensagem: "Muitas tentativas de login. Aguarde antes de tentar novamente.", retryAfter: segundos }, 429);
      response.headers.set("Retry-After", String(segundos));
      return { response };
    }
    if (registro?.blocked_until && Number(registro.blocked_until) <= agora) {
      await env.DB.prepare("DELETE FROM public_api_rate_limits WHERE route_key = ? AND ip_hash = ?").bind("admin-login", ipHash).run();
    }
    return { ipHash };
  } catch (erro) {
    console.error("ERRO AO VERIFICAR BLOQUEIO DE LOGIN:", erro?.message || String(erro));
    return { response: resposta({ sucesso: false, mensagem: "Não foi possível validar o login agora. Tente novamente em instantes." }, 503) };
  }
}

async function registrarFalhaLogin(env, ipHash) {
  try {
    const agora = Date.now();
    const inicioJanela = agora - 15 * 60 * 1000;
    const bloqueioAte = agora + 15 * 60 * 1000;
    const registro = await env.DB.prepare(`
      INSERT INTO public_api_rate_limits
        (route_key, ip_hash, window_started_at, request_count, blocked_until, last_seen_at)
      VALUES ("admin-login", ?, ?, 1, NULL, ?)
      ON CONFLICT(route_key, ip_hash) DO UPDATE SET
        request_count = CASE
          WHEN public_api_rate_limits.window_started_at <= ?
            OR (public_api_rate_limits.blocked_until IS NOT NULL AND public_api_rate_limits.blocked_until <= ?)
            THEN 1
          ELSE public_api_rate_limits.request_count + 1
        END,
        window_started_at = CASE
          WHEN public_api_rate_limits.window_started_at <= ?
            OR (public_api_rate_limits.blocked_until IS NOT NULL AND public_api_rate_limits.blocked_until <= ?)
            THEN ?
          ELSE public_api_rate_limits.window_started_at
        END,
        blocked_until = CASE
          WHEN public_api_rate_limits.window_started_at <= ?
            OR (public_api_rate_limits.blocked_until IS NOT NULL AND public_api_rate_limits.blocked_until <= ?)
            THEN NULL
          WHEN public_api_rate_limits.request_count + 1 >= 8
            THEN ?
          ELSE public_api_rate_limits.blocked_until
        END,
        last_seen_at = ?
      RETURNING request_count, blocked_until
    `).bind(
      ipHash, agora, agora,
      inicioJanela, agora,
      inicioJanela, agora, agora,
      inicioJanela, agora, bloqueioAte,
      agora
    ).first();
    if (Number(registro?.blocked_until || 0) > agora) {
      const segundos = Math.max(1, Math.ceil((Number(registro.blocked_until) - agora) / 1000));
      const response = resposta({ sucesso: false, mensagem: "Muitas tentativas de login. Aguarde 15 minutos antes de tentar novamente.", retryAfter: segundos }, 429);
      response.headers.set("Retry-After", String(segundos));
      return response;
    }
    return null;
  } catch (erro) {
    console.error("ERRO AO REGISTRAR FALHA DE LOGIN:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível validar o login agora. Tente novamente em instantes." }, 503);
  }
}

async function limparFalhasLogin(env, ipHash) {
  if (!ipHash) return;
  await env.DB.prepare("DELETE FROM public_api_rate_limits WHERE route_key = ? AND ip_hash = ?").bind("admin-login", ipHash).run();
}

async function fazerLogin(request, env) {

  const controleLogin = await verificarBloqueioLogin(request, env);
  if (controleLogin.response) return controleLogin.response;

  const body = await request.json().catch(() => ({}));

  const email = String(body.email || "").trim().toLowerCase();

  const senha = String(body.senha || "");



  if (!email || !senha) {

    return resposta({

      sucesso: false,

      mensagem: "Informe o e-mail e a senha."

    }, 400);

  }



  const admin = await env.DB.prepare(`

    SELECT id, name, email, password_hash, password_salt, active, is_superadmin, COALESCE(kit_pickup_only, 0) AS kit_pickup_only

    FROM admins

    WHERE lower(email) = ?

    LIMIT 1

  `).bind(email).first();



  if (!admin || admin.active !== 1 || !admin.password_salt) {
    const limite = await registrarFalhaLogin(env, controleLogin.ipHash);
    return limite || resposta({ sucesso: false, mensagem: "E-mail ou senha inválidos." }, 401);
  }



  const salt = hexParaBytes(admin.password_salt);

  const hashInformado = await gerarHashSenha(senha, salt);



  if (!compararHashes(hashInformado, admin.password_hash)) {
    const limite = await registrarFalhaLogin(env, controleLogin.ipHash);
    return limite || resposta({ sucesso: false, mensagem: "E-mail ou senha inválidos." }, 401);
  }

  await limparFalhasLogin(env, controleLogin.ipHash);



  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));

  const token = bytesParaHex(tokenBytes);

  const tokenHash = await gerarHashToken(token);



  const agora = Math.floor(Date.now() / 1000);

  const expiracao = agora + SESSION_DURATION;



  await env.DB.prepare(`

    DELETE FROM sessions WHERE expires_at <= ?

  `).bind(agora).run();



  await env.DB.prepare(`

    INSERT INTO sessions (token_hash, admin_id, expires_at, created_at)

    VALUES (?, ?, ?, ?)

  `).bind(tokenHash, admin.id, expiracao, agora).run();

  const eventosPermitidos = await obterEventosPermitidos(admin, env);
  if (!eventosPermitidos.length) {
    await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(tokenHash).run();
    return resposta({ sucesso: false, mensagem: "Este usuário não possui acesso a nenhum evento ativo." }, 403);
  }

  return resposta({

    sucesso: true,

    dados: {

      token,

      administrador: {

        id: admin.id,

        nome: admin.name,

        email: admin.email,
        isSuperadmin: Number(admin.is_superadmin || 0) === 1,
        kitPickupOnly: Number(admin.kit_pickup_only || 0) === 1,
        eventos: eventosPermitidos

      },

      expiracaoSegundos: SESSION_DURATION

    }

  });

}



async function validarAdministradorPrincipalRequisicao(request, env) {
  const body = await request.clone().json().catch(() => ({})) || {};
  const admin = await validarSessao(body.token, env);
  if (!admin) {
    return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);
  }
  if (Number(admin.is_superadmin || 0) !== 1) {
    return resposta({ sucesso: false, mensagem: "Acesso permitido somente ao administrador principal." }, 403);
  }
  return null;
}

async function acessoEventoPermitido(admin, evento, env) {
  if (!admin || !evento) return false;
  const eventoId = String(evento).trim().toUpperCase();
  const eventoAtivo = await env.DB.prepare("SELECT id FROM events WHERE id = ? AND active = 1 LIMIT 1").bind(eventoId).first();
  if (!eventoAtivo) return false;
  if (Number(admin.is_superadmin || 0) === 1) return true;
  const permitido = await env.DB.prepare(`
    SELECT e.id FROM admin_event_access a
    INNER JOIN events e ON e.id = a.event_id
    WHERE a.admin_id = ? AND a.event_id = ? AND e.active = 1
    LIMIT 1
  `).bind(admin.id, eventoId).first();
  return Boolean(permitido);
}

async function validarAcessoEventoRequisicao(request, env) {
  const body = await request.clone().json().catch(() => ({})) || {};
  const evento = String(body.evento || "").trim().toUpperCase();
  if (!evento || evento.length > 100) return resposta({ sucesso: false, mensagem: "Selecione um evento para continuar." }, 400);
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);
  if (!(await acessoEventoPermitido(admin, evento, env))) {
    return resposta({ sucesso: false, mensagem: "Você não possui acesso a este evento ou ele está inativo." }, 403);
  }
  return null;
}


function instanteDataHoraEvento(valor, incluirMinutoFinal = false) {
  let texto = String(valor || "").trim().replace(" ", "T");
  if (!texto) return null;

  // Datas sem horário representam o dia inteiro no fuso local do evento.
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
    texto += incluirMinutoFinal ? "T23:59:59" : "T00:00:00";
  }

  // Campos datetime-local não possuem fuso; o evento é interpretado em Fortaleza (UTC-3).
  const possuiFuso = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(texto);
  const possuiMinutos = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(texto);
  const normalizado = possuiFuso ? texto : texto + "-03:00";
  const instante = Date.parse(normalizado);
  if (!Number.isFinite(instante)) return null;

  return incluirMinutoFinal && possuiMinutos ? instante + 59999 : instante;
}

function validadeCheckoutEvento(valor) {
  const instante = instanteDataHoraEvento(valor, true);
  if (instante === null || instante <= Date.now()) return "";
  // A InfinitePay aceita valid_until somente até um ano à frente.
  if (instante > Date.now() + 365 * 24 * 60 * 60 * 1000) return "";
  return new Date(instante).toISOString();
}

function obterPeriodoInscricoes(evento, agora = Date.now()) {
  const inicio = instanteDataHoraEvento(evento?.start_date);
  const fim = instanteDataHoraEvento(evento?.registration_end_date, true);
  return {
    aberto: (inicio === null || agora >= inicio) && (fim === null || agora <= fim),
    aguardandoAbertura: inicio !== null && agora < inicio,
    encerrado: fim !== null && agora > fim
  };
}


async function verificarVagasEsgotadas(env, evento, categoriaId) {
  const limites = await env.DB.prepare("SELECT e.max_registrations AS limite_evento,c.max_registrations AS limite_categoria FROM events e LEFT JOIN categories c ON c.id=? AND c.event_id=e.id WHERE e.id=? LIMIT 1").bind(categoriaId || "", evento).first();
  if (!limites) return false;
  const ocupacaoEvento = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM registrations WHERE event_id=? AND pair_id IS NULL AND UPPER(COALESCE(payment_status,''))='PAGO' AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA')) + (SELECT COUNT(DISTINCT pair_id)*2 FROM registrations WHERE event_id=? AND pair_id IS NOT NULL AND UPPER(COALESCE(payment_status,''))='PAGO' AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA')) AS total").bind(evento,evento).first();
  if (limites.limite_evento != null && Number(ocupacaoEvento?.total || 0) >= Number(limites.limite_evento)) return true;
  if (categoriaId && limites.limite_categoria != null) {
    const ocupacaoCategoria = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM registrations WHERE event_id=? AND category_id=? AND pair_id IS NULL AND UPPER(COALESCE(payment_status,''))='PAGO' AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA')) + (SELECT COUNT(DISTINCT pair_id)*2 FROM registrations WHERE event_id=? AND category_id=? AND pair_id IS NOT NULL AND UPPER(COALESCE(payment_status,''))='PAGO' AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA')) AS total").bind(evento,categoriaId,evento,categoriaId).first();
    if (Number(ocupacaoCategoria?.total || 0) >= Number(limites.limite_categoria)) return true;
  }
  return false;
}
async function gerenciarEventos(request, env) {
  await garantirLimitesInscricoesSchema(env);
  const body = await request.json().catch(() => ({}));
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);
  if (Number(admin.is_superadmin || 0) !== 1) return resposta({ sucesso: false, mensagem: "Apenas o administrador principal pode criar ou alterar eventos." }, 403);

  const action = String(body.action || "listar");
  if (action === "listar") {
    const r = await env.DB.prepare(`SELECT id, name, type, active, start_date, registration_end_date, event_date, maps_url, whatsapp_group_url, plate_start_number, last_plate_number, max_registrations, created_at FROM events ORDER BY created_at DESC, name`).all();
    const eventos = await Promise.all((r.results || []).map(async ev => {
      const categorias = await env.DB.prepare("SELECT id, name, max_registrations FROM categories WHERE event_id=? AND active=1 ORDER BY name COLLATE NOCASE").bind(ev.id).all();
      return { ...ev, category_limits: categorias.results || [] };
    }));
    return resposta({ sucesso: true, dados: { eventos } });
  }

  if (action === "criar" || action === "alterar") {
    const id = String(body.codigo || body.id || "").trim().toUpperCase();
    const nome = String(body.nome || "").trim();
    const tipo = String(body.tipo || "").trim().toUpperCase();
    const inicio = String(body.inicioInscricoes || "").trim();
    const encerramento = String(body.fimInscricoes || "").trim();
    const dataEvento = String(body.dataEvento || "").trim();
    const maps = String(body.mapsUrl || "").trim();
    const whatsappGroupUrl = String(body.whatsappGroupUrl || "").trim();
    const numeroInicialPlaca = Number(body.numeroInicialPlaca ?? 1);
    const temLimiteGeral = Object.prototype.hasOwnProperty.call(body, "limiteInscricoes");
    const limiteGeral = !temLimiteGeral || body.limiteInscricoes === "" || body.limiteInscricoes == null ? null : Number(body.limiteInscricoes);
    const limitesCategorias = body.limitesCategorias && typeof body.limitesCategorias === "object" && !Array.isArray(body.limitesCategorias) ? body.limitesCategorias : {};
    if (limiteGeral !== null && (!Number.isSafeInteger(limiteGeral) || limiteGeral < 1 || limiteGeral > 1000000)) return resposta({ sucesso: false, mensagem: "O limite geral deve ser um inteiro entre 1 e 1.000.000 ou ficar vazio para ilimitado." }, 400);
    if (!Number.isSafeInteger(numeroInicialPlaca) || numeroInicialPlaca < 1 || numeroInicialPlaca > 999999999) return resposta({ sucesso: false, mensagem: "Informe um número inicial de placa entre 1 e 999.999.999." }, 400);
    if (!/^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(id)) return resposta({ sucesso: false, mensagem: "O código deve ter de 3 a 40 caracteres: letras, números, hífen ou underline." }, 400);
    if (!nome || nome.length > 160) return resposta({ sucesso: false, mensagem: "Informe o nome do evento (até 160 caracteres)." }, 400);
    if (!["MTB", "TRAIL"].includes(tipo)) return resposta({ sucesso: false, mensagem: "Selecione MTB ou TRAIL." }, 400);
if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(inicio) || instanteDataHoraEvento(inicio) === null) return resposta({ sucesso: false, mensagem: "Informe uma data e hora válidas para a abertura das inscrições." }, 400);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(encerramento) || instanteDataHoraEvento(encerramento, true) === null) return resposta({ sucesso: false, mensagem: "Informe uma data e hora válidas para o encerramento das inscrições." }, 400);
    if (instanteDataHoraEvento(encerramento, true) <= instanteDataHoraEvento(inicio)) return resposta({ sucesso: false, mensagem: "O encerramento das inscrições deve ser posterior à abertura." }, 400);
    if (maps && !/^https:\/\//i.test(maps)) return resposta({ sucesso: false, mensagem: "O link do Google Maps deve começar com https://." }, 400);
    if (whatsappGroupUrl && !/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+(?:[/?#].*)?$/i.test(whatsappGroupUrl)) return resposta({ sucesso: false, mensagem: "Informe um link válido de convite para o grupo do WhatsApp (https://chat.whatsapp.com/...)." }, 400);

    if (action === "criar") {
      const existe = await env.DB.prepare(`SELECT id FROM events WHERE id = ?`).bind(id).first();
      if (existe) return resposta({ sucesso: false, mensagem: "Já existe um evento com esse código." }, 409);
      await env.DB.prepare(`INSERT INTO events (id, name, type, active, start_date, registration_end_date, event_date, maps_url, whatsapp_group_url, plate_start_number, last_plate_number, max_registrations, created_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`)
        .bind(id, nome, tipo, inicio || null, encerramento || null, dataEvento || null, maps || null, whatsappGroupUrl || null, numeroInicialPlaca, numeroInicialPlaca - 1, limiteGeral).run();
      return resposta({ sucesso: true, dados: { id } });
    }

    const originalId = String(body.id || "").trim().toUpperCase();
    if (!originalId) return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);
    if (id !== originalId) return resposta({ sucesso: false, mensagem: "O código do evento não pode ser alterado depois da criação, pois identifica inscrições e dados vinculados." }, 400);
    const limitesCategoriasValidados = [];
    for (const [categoriaId, valor] of Object.entries(limitesCategorias)) {
      const limite = valor === "" || valor == null ? null : Number(valor);
      if (limite !== null && (!Number.isSafeInteger(limite) || limite < 1 || limite > 1000000)) return resposta({ sucesso: false, mensagem: "Os limites por categoria devem ser inteiros entre 1 e 1.000.000 ou ficar vazios para ilimitado." }, 400);
      const categoria = await env.DB.prepare("SELECT id FROM categories WHERE id=? AND event_id=? AND active=1 LIMIT 1").bind(categoriaId, originalId).first();
      if (!categoria) return resposta({ sucesso: false, mensagem: "Uma das categorias informadas não pertence a este evento ou não está disponível." }, 400);
      limitesCategoriasValidados.push({ categoriaId, limite });
    }
    const eventoExiste = await env.DB.prepare("SELECT id FROM events WHERE id=? LIMIT 1").bind(originalId).first();
    if (!eventoExiste) return resposta({ sucesso: false, mensagem: "Evento não encontrado." }, 404);
    const result = await env.DB.prepare(`UPDATE events
      SET name = ?, type = ?, start_date = ?, registration_end_date = ?, event_date = ?, maps_url = ?, whatsapp_group_url = ?, max_registrations = CASE WHEN ? = 1 THEN ? ELSE max_registrations END,
          plate_start_number = CASE WHEN last_plate_number = plate_start_number - 1 THEN ? ELSE plate_start_number END,
          last_plate_number = CASE WHEN last_plate_number = plate_start_number - 1 THEN ? - 1 ELSE last_plate_number END
      WHERE id = ?`)
      .bind(nome, tipo, inicio || null, encerramento || null, dataEvento || null, maps || null, whatsappGroupUrl || null, temLimiteGeral ? 1 : 0, limiteGeral, numeroInicialPlaca, numeroInicialPlaca, originalId).run();
    for (const item of limitesCategoriasValidados) {
      await env.DB.prepare("UPDATE categories SET max_registrations=? WHERE id=? AND event_id=?").bind(item.limite, item.categoriaId, originalId).run();
    }
    return resposta({ sucesso: true, dados: { id: originalId } });
  }

  if (action === "status") {
    const id = String(body.id || "").trim().toUpperCase();
    const ativo = Number(body.ativo) === 1 ? 1 : 0;
    if (!id) return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);
    const result = await env.DB.prepare(`UPDATE events SET active = ? WHERE id = ?`).bind(ativo, id).run();
    if (!result.meta?.changes) return resposta({ sucesso: false, mensagem: "Evento não encontrado." }, 404);
    return resposta({ sucesso: true, dados: { id, active: ativo } });
  }

  return resposta({ sucesso: false, mensagem: "Ação de evento inválida." }, 400);
}


async function garantirSchemaAutorizacaoOfflineKits(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS kit_pickup_offline_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      admin_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_kit_pickup_offline_tokens_admin_event ON kit_pickup_offline_tokens(admin_id,event_id,device_id)").run();
}

async function emitirAutorizacaoOfflineKits(request, env) {
  const body = await request.json().catch(() => ({}));
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({sucesso:false,mensagem:"Sessão inválida ou expirada. Entre novamente para preparar o acesso offline."},401);
  const evento = String(body.evento || "").trim().toUpperCase();
  const deviceId = String(body.device_id || "").trim();
  if (!evento || !(await acessoEventoPermitido(admin,evento,env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento."},403);
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(deviceId)) return resposta({sucesso:false,mensagem:"Identificação do aparelho inválida."},400);
  await garantirSchemaAutorizacaoOfflineKits(env);
  const token = crypto.randomUUID() + crypto.randomUUID();
  const tokenHash = await gerarHashToken(token);
  const issuedAt = Math.floor(Date.now()/1000);
  const expiresAt = issuedAt + 24*60*60;
  await env.DB.prepare(`
    INSERT INTO kit_pickup_offline_tokens(token_hash,admin_id,event_id,device_id,issued_at,expires_at)
    VALUES(?,?,?,?,?,?)
  `).bind(tokenHash,String(admin.id),evento,deviceId,issuedAt,expiresAt).run();
  return resposta({sucesso:true,dados:{token,device_id:deviceId,issued_at:issuedAt,expires_at:expiresAt,validade_horas:24}});
}

async function sincronizarRetiradaOfflineKits(request, env) {
  const body = await request.clone().json().catch(() => ({}));
  const token = String(body.offline_token || "").trim();
  const evento = String(body.evento || "").trim().toUpperCase();
  const deviceId = String(body.device_id || "").trim();
  const action = String(body.action || "");
  if (!token || !evento || !deviceId || !["registrar","listar"].includes(action)) {
    return resposta({sucesso:false,mensagem:"Autorização ou dados da sincronização offline inválidos."},400);
  }
  await garantirSchemaAutorizacaoOfflineKits(env);
  const tokenHash = await gerarHashToken(token);
  const authorization = await env.DB.prepare(`
    SELECT t.admin_id,t.event_id,t.device_id,t.issued_at,t.expires_at,
           a.id,a.name,a.email,COALESCE(a.is_superadmin,0) AS is_superadmin,
           COALESCE(a.kit_pickup_only,0) AS kit_pickup_only
    FROM kit_pickup_offline_tokens t
    INNER JOIN admins a ON a.id=t.admin_id
    WHERE t.token_hash=? AND a.active=1
    LIMIT 1
  `).bind(tokenHash).first();
  if (!authorization || authorization.event_id !== evento || authorization.device_id !== deviceId) {
    return resposta({sucesso:false,mensagem:"Autorização offline inválida para este aparelho ou evento."},401);
  }
  if (action === "registrar") {
    const pickedUpAt = Date.parse(String(body.picked_up_at || ""));
    if (!Number.isFinite(pickedUpAt) ||
        pickedUpAt < Number(authorization.issued_at)*1000 ||
        pickedUpAt > Number(authorization.expires_at)*1000) {
      return resposta({sucesso:false,mensagem:"Esta retirada foi registrada fora do período de autorização de 24 horas. Os dados continuam salvos no aparelho."},403);
    }
  }
  if (!(await acessoEventoPermitido(authorization,evento,env))) {
    return resposta({sucesso:false,mensagem:"O acesso deste usuário ao evento foi revogado ou o evento está inativo."},403);
  }
  return await gerenciarRetiradaKits(request,env,authorization);
}

async function gerenciarRetiradaKits(request, env, adminOverride = null) {
  const body = await request.json().catch(() => ({}));
  const admin = adminOverride || await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso:false, mensagem:"Sessão inválida ou expirada." },401);
  const evento = String(body.evento || "").trim().toUpperCase();
  if (!evento || !(await acessoEventoPermitido(admin,evento,env))) {
    return resposta({ sucesso:false,mensagem:"Você não possui acesso a este evento." },403);
  }
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS kit_pickups (
      registration_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      drive_file_id TEXT NOT NULL,
      photo_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      photo_size INTEGER NOT NULL,
      delivered_by_id TEXT,
      delivered_by_name TEXT NOT NULL,
      delivered_by_email TEXT,
      delivered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  const pickupColumns = await env.DB.prepare("PRAGMA table_info(kit_pickups)").all();
  if (!(pickupColumns.results || []).some(column => column.name === "picked_up_by_name")) {
    await env.DB.prepare("ALTER TABLE kit_pickups ADD COLUMN picked_up_by_name TEXT").run();
  }
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS kit_pickup_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL,
      registration_id TEXT NOT NULL,
      action TEXT NOT NULL,
      performed_by_id TEXT,
      performed_by_name TEXT NOT NULL,
      performed_by_email TEXT,
      picked_up_by_name TEXT,
      photo_name TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_kit_pickup_audit_event_registration
    ON kit_pickup_audit (event_id, registration_id, created_at)
  `).run();

  const action = String(body.action || "listar");
  if (action === "listar") {
    const result = await env.DB.prepare(`
      SELECT r.id,r.registration_number,r.plate_number,r.name,r.cpf,r.category_name,
        r.payment_status,r.is_courtesy,r.pair_id,
        k.drive_file_id,k.photo_name,k.mime_type,k.photo_size,k.delivered_by_name,k.delivered_by_email,k.picked_up_by_name,k.delivered_at
      FROM registrations r
      LEFT JOIN kit_pickups k ON k.registration_id=r.id AND k.event_id=r.event_id
      WHERE r.event_id=?
        AND (UPPER(TRIM(r.payment_status))='PAGO' OR COALESCE(r.is_courtesy,0)=1)
        AND UPPER(TRIM(COALESCE(r.registration_status,''))) NOT IN ('CANCELADO','CANCELADA')
        AND UPPER(TRIM(COALESCE(r.payment_status,''))) NOT IN ('CANCELADO','CANCELADA')
      ORDER BY CASE WHEN k.registration_id IS NULL THEN 0 ELSE 1 END, r.name COLLATE NOCASE
    `).bind(evento).all();
    const rows = result.results || [];
    const total = rows.length;
    const retirados = rows.filter(x=>x.drive_file_id).length;
    return resposta({sucesso:true,dados:{atletas:rows.map(x=>({
      id:x.id,numeroInscricao:x.registration_number,numeroPlaca:x.plate_number==null?"":String(x.plate_number),
      nome:x.name,cpf:x.cpf,categoria:x.category_name,pagamento:x.payment_status,
      cortesia:Number(x.is_courtesy||0)===1,pairId:x.pair_id||"",
      retirado:Boolean(x.drive_file_id),fotoNome:x.photo_name||"",
      entreguePor:x.delivered_by_name||"",entreguePorEmail:x.delivered_by_email||"",retiradoPor:x.picked_up_by_name||x.name,entregueEm:x.delivered_at||""
    })),resumo:{total,retirados,pendentes:total-retirados}}});
  }

  if (action === "registrar") {
    const registrationId = String(body.registration_id || "").trim();
    const pickedUpByName = String(body.picked_up_by_name || "").trim().slice(0,120);
    const pickedUpAtRaw = String(body.picked_up_at || "").trim();
    const pickedUpAtDate = pickedUpAtRaw ? new Date(pickedUpAtRaw) : null;
    if (pickedUpAtRaw && !Number.isFinite(pickedUpAtDate.getTime())) {
      return resposta({sucesso:false,mensagem:"Data e horário da retirada inválidos."},400);
    }
    if (pickedUpAtDate && pickedUpAtDate.getTime() > Date.now() + 5 * 60 * 1000) {
      return resposta({sucesso:false,mensagem:"A data da retirada não pode estar no futuro."},400);
    }
    const pickedUpAt = pickedUpAtDate ? pickedUpAtDate.toISOString() : null;
    const mime = String(body.mime_type || "").toLowerCase();
    const fileBase64 = String(body.file_base64 || "");
    if (!registrationId) return resposta({sucesso:false,mensagem:"Atleta inválido."},400);
    if (!pickedUpByName) return resposta({sucesso:false,mensagem:"Informe quem está retirando o kit."},400);
    if (!["image/jpeg","image/png","image/webp"].includes(mime)) return resposta({sucesso:false,mensagem:"Envie uma foto JPG, PNG ou WEBP."},400);
    if (!fileBase64 || fileBase64.length>7_000_000) return resposta({sucesso:false,mensagem:"Foto vazia ou maior que 5 MB."},400);
    let bytes;
    try { const binary=atob(fileBase64); bytes=Uint8Array.from(binary,ch=>ch.charCodeAt(0)); }
    catch { return resposta({sucesso:false,mensagem:"Arquivo de foto inválido."},400); }
    if (!bytes.length || bytes.length>5*1024*1024) return resposta({sucesso:false,mensagem:"A foto deve ter no máximo 5 MB."},400);
    const starts = sig => sig.every((v,i)=>bytes[i]===v);
    const valid = mime==="image/jpeg" ? starts([0xFF,0xD8,0xFF]) :
      mime==="image/png" ? starts([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A]) :
      starts([0x52,0x49,0x46,0x46]) && String.fromCharCode(...bytes.slice(8,12))==="WEBP";
    if (!valid) return resposta({sucesso:false,mensagem:"O conteúdo não corresponde ao formato da foto."},400);
    const athlete = await env.DB.prepare(`
      SELECT id,registration_number,name,cpf,payment_status,is_courtesy,registration_status
      FROM registrations WHERE id=? AND event_id=? LIMIT 1
    `).bind(registrationId,evento).first();
    if (!athlete) return resposta({sucesso:false,mensagem:"Inscrição não encontrada neste evento."},404);
    const paid = String(athlete.payment_status||"").trim().toUpperCase()==="PAGO" || Number(athlete.is_courtesy||0)===1;
    const canceled = ["CANCELADO","CANCELADA"].includes(String(athlete.payment_status||"").trim().toUpperCase()) ||
      ["CANCELADO","CANCELADA"].includes(String(athlete.registration_status||"").trim().toUpperCase());
    if (!paid || canceled) return resposta({sucesso:false,mensagem:"A retirada está disponível somente para atletas pagos ou cortesia."},409);
    const existing = await env.DB.prepare("SELECT registration_id FROM kit_pickups WHERE registration_id=? AND event_id=?").bind(registrationId,evento).first();
    if (existing) return resposta({sucesso:false,mensagem:"A retirada deste kit já foi registrada."},409);
    if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) return resposta({sucesso:false,mensagem:"Integração com Google Drive não configurada no Worker."},503);
    const safeNumber = String(athlete.registration_number||"").replace(/[^A-Za-z0-9_-]/g,"").slice(0,80);
    const fileName = `Retirada-kit-${safeNumber}-${Date.now()}.${mime==="image/png"?"png":mime==="image/webp"?"webp":"jpg"}`;
    let upstream,result;
    try {
      upstream=await fetch(env.GAS_WEBAPP_URL,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},
        body:JSON.stringify({action:"uploadKitPickupPhotoWorker",internalSecret:env.GAS_UPLOAD_SECRET,eventId:evento,
          registrationId,registrationNumber:athlete.registration_number,fileName,mimeType:mime,fileBase64}),redirect:"follow"});
      result=await upstream.json();
    } catch(error) {
      console.error("ERRO NO UPLOAD DA FOTO DE RETIRADA:",error?.message||String(error));
      return resposta({sucesso:false,mensagem:"Falha na comunicação com o Google Drive."},502);
    }
    if (!upstream.ok || !result.sucesso || !result.dados?.fileId) return resposta({sucesso:false,mensagem:result.mensagem||"Não foi possível salvar a foto no Google Drive."},502);
    const actorName=String(admin.name||admin.email||"Administrador");
    const actorId=String(admin.id||"");
    const saved=await env.DB.batch([
      env.DB.prepare(`
        INSERT OR IGNORE INTO kit_pickups
        (registration_id,event_id,drive_file_id,photo_name,mime_type,photo_size,delivered_by_id,delivered_by_name,delivered_by_email,picked_up_by_name,delivered_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,COALESCE(?,CURRENT_TIMESTAMP),CURRENT_TIMESTAMP)
      `).bind(registrationId,evento,result.dados.fileId,fileName,mime,bytes.length,actorId,actorName,String(admin.email||""),pickedUpByName,pickedUpAt),
      env.DB.prepare(`
        INSERT INTO kit_pickup_audit
        (event_id,registration_id,action,performed_by_id,performed_by_name,performed_by_email,picked_up_by_name,photo_name,created_at)
        SELECT ?,?, 'KIT_RETIRADO', ?,?,?,?,?,COALESCE(?,CURRENT_TIMESTAMP)
        WHERE changes() > 0
      `).bind(evento,registrationId,actorId,actorName,String(admin.email||""),pickedUpByName,fileName,pickedUpAt)
    ]);
    if (!saved?.[0]?.meta?.changes) return resposta({sucesso:false,mensagem:"A retirada já foi registrada por outro usuário."},409);
    if (!saved?.[1]?.meta?.changes) {
      console.error("RETIRADA REGISTRADA SEM AUDITORIA:", { evento, registrationId, actorId });
      return resposta({sucesso:false,mensagem:"A retirada foi registrada, mas não foi possível concluir a auditoria. Avise o administrador principal."},500);
    }
    return resposta({sucesso:true,mensagem:"Retirada registrada com foto e auditoria.",dados:{registration_id:registrationId,entreguePor:actorName,entregueEm:pickedUpAt || null}});
  }
  return resposta({sucesso:false,mensagem:"Ação de retirada de kits inválida."},400);
}

async function obterFotoRetiradaKit(request, env) {
  const body=await request.json().catch(()=>({}));
  const admin=await validarSessao(body.token,env);
  if (!admin) return resposta({sucesso:false,mensagem:"Sessão inválida ou expirada."},401);
  const evento=String(body.evento||"").trim().toUpperCase();
  if (!evento || !(await acessoEventoPermitido(admin,evento,env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento."},403);
  const row=await env.DB.prepare(`
    SELECT k.drive_file_id,k.mime_type,k.photo_name,r.registration_number
    FROM kit_pickups k
    INNER JOIN registrations r ON r.id=k.registration_id AND r.event_id=k.event_id
    WHERE k.registration_id=? AND k.event_id=? LIMIT 1
  `).bind(String(body.registration_id||""),evento).first();
  if (!row) return resposta({sucesso:false,mensagem:"Foto de retirada não encontrada."},404);
  if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) return resposta({sucesso:false,mensagem:"Integração com Google Drive não configurada."},503);
  try {
    const upstream=await fetch(env.GAS_WEBAPP_URL,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},
      body:JSON.stringify({action:"getKitPickupPhotoWorker",internalSecret:env.GAS_UPLOAD_SECRET,eventId:evento,
        registrationId:String(body.registration_id||""),registrationNumber:row.registration_number,fileId:row.drive_file_id}),redirect:"follow"});
    const result=await upstream.json();
    if (!upstream.ok || !result.sucesso || !result.dados?.base64) return resposta({sucesso:false,mensagem:result.mensagem||"Não foi possível carregar a foto."},502);
    return resposta({sucesso:true,dados:{base64:result.dados.base64,mimeType:result.dados.mimeType||row.mime_type,nome:result.dados.nome||row.photo_name}});
  } catch(error) {
    console.error("ERRO AO CONSULTAR FOTO DE RETIRADA:",error?.message||String(error));
    return resposta({sucesso:false,mensagem:"Falha na comunicação com o Google Drive."},502);
  }
}

async function gerenciarChecklists(request, env) {
  const body = await request.json().catch(() => ({}));
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);

  const evento = String(body.evento || "").trim().toUpperCase();
  if (!evento) return resposta({ sucesso: false, mensagem: "Selecione um evento." }, 400);
  if (!(await acessoEventoPermitido(admin, evento, env))) {
    return resposta({ sucesso: false, mensagem: "Você não possui acesso a este evento ou ele está inativo." }, 403);
  }
  const eventoExiste = await env.DB.prepare("SELECT id FROM events WHERE id=?").bind(evento).first();
  if (!eventoExiste) return resposta({ sucesso: false, mensagem: "Evento não encontrado." }, 404);
  const registrarAuditoriaItem = async (checklistId, itemId, action, details) => {
    await env.DB.prepare(`
      INSERT INTO checklist_history (checklist_id,checklist_item_id,event_id,actor_id,actor_name,actor_email,action,details,created_at)
      VALUES (?,?,?,?,?,?,?, ?,CURRENT_TIMESTAMP)
    `).bind(checklistId,itemId,evento,String(admin.id || ""),String(admin.name || admin.email || "Administrador"),String(admin.email || ""),action,details || "").run();
  };
  const registrarAuditoriaChecklist = async (checklistId, action, details) => {
    await env.DB.prepare(`
      INSERT INTO checklist_audit (checklist_id,event_id,actor_id,actor_name,actor_email,action,details,created_at)
      VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
    `).bind(checklistId,evento,String(admin.id || ""),String(admin.name || admin.email || "Administrador"),String(admin.email || ""),action,details || "").run();
  };

  const action = String(body.action || "listar");
  if (action === "listar") {
    const r = await env.DB.prepare(`
      SELECT c.checklist_id, c.event_id, c.title, c.description, c.status,
             c.created_at, c.updated_at, c.archived_at,
             (SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id=c.checklist_id) AS total_items,
             (SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id=c.checklist_id AND i.active=1) AS active_items
      FROM checklists c
      WHERE c.event_id=?
      ORDER BY c.checklist_id DESC
    `).bind(evento).all();
    return resposta({ sucesso: true, dados: { checklists: r.results || [] } });
  }

  if (action === "criar" || action === "alterar") {
    const title = String(body.title || "").trim();
    const description = String(body.description || "").trim();
    const items = Array.isArray(body.items) ? body.items : [];
    if (!title || title.length > 160) return resposta({ sucesso: false, mensagem: "Informe o título do checklist (até 160 caracteres)." }, 400);
    if (description.length > 1000) return resposta({ sucesso: false, mensagem: "A descrição deve ter até 1.000 caracteres." }, 400);
    if (items.length > 300) return resposta({ sucesso: false, mensagem: "O checklist permite até 300 itens." }, 400);

    const normalized = [];
    for (const item of items) {
      const desc = String(item.description || "").trim();
      if (!desc || desc.length > 300) return resposta({ sucesso: false, mensagem: "Cada item deve ter uma descrição de até 300 caracteres." }, 400);
      const id = item.checklist_item_id == null || item.checklist_item_id === "" ? null : Number(item.checklist_item_id);
      if (id !== null && (!Number.isSafeInteger(id) || id < 1)) return resposta({ sucesso: false, mensagem: "Identificador de item inválido." }, 400);
      normalized.push({ id, description: desc, active: item.active === false || Number(item.active) === 0 ? 0 : 1 });
    }

    if (action === "criar") {
      const result = await env.DB.prepare(`
        INSERT INTO checklists (event_id,title,description,status,created_by)
        VALUES (?,?,?,'active',?)
      `).bind(evento, title, description, String(admin.id || "")).run();
      const checklistId = Number(result.meta?.last_row_id || 0);
      if (!checklistId) return resposta({ sucesso: false, mensagem: "Não foi possível criar o checklist." }, 500);
      await registrarAuditoriaChecklist(checklistId,"checklist_created",`Checklist criado: ${title}`);
      for (const item of normalized) {
        const created = await env.DB.prepare(`
          INSERT INTO checklist_items (checklist_id,description,active,created_by,inactivated_by,inactivated_at)
          VALUES (?,?,?,?,?,CASE WHEN ?=0 THEN CURRENT_TIMESTAMP ELSE NULL END)
        `).bind(checklistId, item.description, item.active, String(admin.id || ""), item.active ? null : String(admin.id || ""), item.active).run();
        const itemId = Number(created.meta?.last_row_id || 0);
        if (itemId) await registrarAuditoriaItem(checklistId,itemId,"item_created",`Item criado no Admin: ${item.description}${item.active ? "" : " (inativo)"}`);
      }
      return resposta({ sucesso: true, mensagem: "Checklist criado.", dados: { checklist_id: checklistId } });
    }

    const checklistId = Number(body.checklist_id);
    if (!Number.isSafeInteger(checklistId) || checklistId < 1) return resposta({ sucesso: false, mensagem: "Checklist inválido." }, 400);
    const current = await env.DB.prepare("SELECT checklist_id,status,title,description FROM checklists WHERE checklist_id=? AND event_id=?").bind(checklistId, evento).first();
    if (!current) return resposta({ sucesso: false, mensagem: "Checklist não encontrado neste evento." }, 404);
    if (current.status !== "active") return resposta({ sucesso: false, mensagem: "Reative o checklist antes de editá-lo." }, 409);
    const idsItensInformados = normalized.filter(item => item.id !== null).map(item => item.id);
    if (new Set(idsItensInformados).size !== idsItensInformados.length) {
      return resposta({ sucesso: false, mensagem: "Um item foi enviado mais de uma vez." }, 400);
    }
    for (const itemId of idsItensInformados) {
      const pertence = await env.DB.prepare("SELECT checklist_item_id FROM checklist_items WHERE checklist_item_id=? AND checklist_id=?").bind(itemId,checklistId).first();
      if (!pertence) return resposta({ sucesso: false, mensagem: "Um dos itens não pertence a este checklist." }, 400);
    }

    await env.DB.prepare(`
      UPDATE checklists SET title=?,description=?,updated_by=?,updated_at=CURRENT_TIMESTAMP
      WHERE checklist_id=? AND event_id=?
    `).bind(title, description, String(admin.id || ""), checklistId, evento).run();
    if (String(current.title || "") !== title || String(current.description || "") !== description) {
      await registrarAuditoriaChecklist(checklistId,"checklist_updated",`Dados gerais alterados. Título anterior: ${current.title}. Novo título: ${title}. Descrição anterior: ${current.description || ""}. Nova descrição: ${description}.`);
    }

    for (const item of normalized) {
      if (item.id === null) {
        const created = await env.DB.prepare(`
          INSERT INTO checklist_items (checklist_id,description,active,created_by,inactivated_by,inactivated_at)
          VALUES (?,?,?,?,?,CASE WHEN ?=0 THEN CURRENT_TIMESTAMP ELSE NULL END)
        `).bind(checklistId, item.description, item.active, String(admin.id || ""), item.active ? null : String(admin.id || ""), item.active).run();
        const itemId = Number(created.meta?.last_row_id || 0);
        if (itemId) await registrarAuditoriaItem(checklistId,itemId,"item_created",`Item adicionado pelo Admin: ${item.description}${item.active ? "" : " (inativo)"}`);
      } else {
        const existing = await env.DB.prepare("SELECT checklist_item_id,active,description FROM checklist_items WHERE checklist_item_id=? AND checklist_id=?").bind(item.id, checklistId).first();
        if (!existing) return resposta({ sucesso: false, mensagem: "Um dos itens não pertence a este checklist." }, 400);
        await env.DB.prepare(`
          UPDATE checklist_items
          SET description=?,active=?,updated_by=?,
              inactivated_by=CASE WHEN ?=0 AND active=1 THEN ? WHEN ?=1 THEN NULL ELSE inactivated_by END,
              inactivated_at=CASE WHEN ?=0 AND active=1 THEN CURRENT_TIMESTAMP WHEN ?=1 THEN NULL ELSE inactivated_at END,
              updated_at=CURRENT_TIMESTAMP
          WHERE checklist_item_id=? AND checklist_id=?
        `).bind(item.description,item.active,String(admin.id || ""),item.active,String(admin.id || ""),item.active,item.active,item.active,item.id,checklistId).run();
        if (String(existing.description || "") !== item.description) await registrarAuditoriaItem(checklistId,item.id,"item_description_changed",`Descrição alterada de: ${existing.description} | Para: ${item.description}`);
        if (Number(existing.active) !== item.active) await registrarAuditoriaItem(checklistId,item.id,item.active ? "item_reactivated" : "item_inactivated",item.active ? "Item reativado pelo Admin." : "Item inativado pelo Admin.");
      }
    }
    return resposta({ sucesso: true, mensagem: "Checklist atualizado.", dados: { checklist_id: checklistId } });
  }

  if (action === "itens") {
    const checklistId = Number(body.checklist_id);
    if (!Number.isSafeInteger(checklistId) || checklistId < 1) return resposta({ sucesso: false, mensagem: "Checklist inválido." }, 400);
    const checklist = await env.DB.prepare("SELECT checklist_id,status FROM checklists WHERE checklist_id=? AND event_id=?").bind(checklistId, evento).first();
    if (!checklist) return resposta({ sucesso: false, mensagem: "Checklist não encontrado neste evento." }, 404);
    const r = await env.DB.prepare(`
      SELECT checklist_item_id,checklist_id,description,active,created_at,updated_at,inactivated_by,inactivated_at
      FROM checklist_items WHERE checklist_id=? ORDER BY checklist_item_id
    `).bind(checklistId).all();
    return resposta({ sucesso: true, dados: { itens: r.results || [] } });
  }

  if (action === "status") {
    const checklistId = Number(body.checklist_id);
    const status = String(body.status || "");
    if (!Number.isSafeInteger(checklistId) || checklistId < 1 || !["active","archived"].includes(status)) return resposta({ sucesso: false, mensagem: "Dados de status inválidos." }, 400);
    const current = await env.DB.prepare("SELECT checklist_id,status FROM checklists WHERE checklist_id=? AND event_id=?").bind(checklistId,evento).first();
    if (!current) return resposta({ sucesso: false, mensagem: "Checklist não encontrado neste evento." }, 404);
    await env.DB.prepare(`
      UPDATE checklists SET status=?,updated_by=?,updated_at=CURRENT_TIMESTAMP,
        archived_at=CASE WHEN ?='archived' THEN CURRENT_TIMESTAMP ELSE NULL END
      WHERE checklist_id=? AND event_id=?
    `).bind(status,String(admin.id || ""),status,checklistId,evento).run();
    await registrarAuditoriaChecklist(checklistId,status === "archived" ? "checklist_archived" : "checklist_reactivated",status === "archived" ? "Checklist arquivado no Admin." : "Checklist reativado no Admin.");
    return resposta({ sucesso: true, mensagem: status === "archived" ? "Checklist arquivado." : "Checklist reativado.", dados: { checklist_id: checklistId, status } });
  }

  return resposta({ sucesso: false, mensagem: "Ação de checklist inválida." }, 400);
}



async function gerenciarExecucaoChecklist(request, env) {
  const body = await request.json().catch(() => ({}));
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso:false, mensagem:"Sessão inválida ou expirada. Entre novamente." }, 401);
  const checklistId = Number(body.checklist_id);
  if (!Number.isSafeInteger(checklistId) || checklistId < 1) return resposta({ sucesso:false, mensagem:"Checklist inválido." }, 400);
  const checklist = await env.DB.prepare(`
    SELECT c.checklist_id,c.event_id,c.title,c.description,c.status,e.name AS event_name
    FROM checklists c INNER JOIN events e ON e.id=c.event_id
    WHERE c.checklist_id=? LIMIT 1
  `).bind(checklistId).first();
  if (!checklist) return resposta({ sucesso:false, mensagem:"Checklist não encontrado." }, 404);
  if (!(await acessoEventoPermitido(admin, checklist.event_id, env))) return resposta({ sucesso:false, mensagem:"Você não possui acesso a este evento." }, 403);
  const action = String(body.action || "carregar");
  const actorId = String(admin.id);
  const actorName = String(admin.name || admin.email || "Usuário");
  const actorEmail = String(admin.email || "");
  const ensureItem = async (itemId) => {
    const id = Number(itemId);
    if (!Number.isSafeInteger(id) || id < 1) return null;
    return await env.DB.prepare(`SELECT checklist_item_id,checklist_id,description,active,execution_status,resolved_by,resolved_at FROM checklist_items WHERE checklist_item_id=? AND checklist_id=?`).bind(id, checklistId).first();
  };
  const audit = async (itemId, kind, details, previousStatus=null, newStatus=null) => {
    const r = await env.DB.prepare(`
      INSERT INTO checklist_history (checklist_id,checklist_item_id,event_id,actor_id,actor_name,actor_email,action,details,previous_status,new_status,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
    `).bind(checklistId,itemId,checklist.event_id,actorId,actorName,actorEmail,kind,details || "",previousStatus,newStatus).run();
    return Number(r.meta?.last_row_id || 0);
  };
  if (action === "carregar") {
    const items = await env.DB.prepare(`
      SELECT i.checklist_item_id,i.checklist_id,i.description,i.active,i.execution_status,i.resolved_by,i.resolved_at,
        (SELECT h.actor_name FROM checklist_history h WHERE h.checklist_item_id=i.checklist_item_id AND h.action='status_changed' AND h.new_status='resolved' ORDER BY h.history_id DESC LIMIT 1) AS resolved_by_name
      FROM checklist_items i WHERE i.checklist_id=? ORDER BY i.checklist_item_id
    `).bind(checklistId).all();
    const counts = await env.DB.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN execution_status='resolved' THEN 1 ELSE 0 END) AS resolved, SUM(CASE WHEN execution_status='in_progress' THEN 1 ELSE 0 END) AS in_progress FROM checklist_items WHERE checklist_id=? AND active=1`).bind(checklistId).first();
    return resposta({sucesso:true,dados:{checklist,items:items.results||[],counts:counts||{}}});
  }
  if (checklist.status !== "active" && action !== "historico") return resposta({sucesso:false,mensagem:"Este checklist está arquivado e disponível somente para consulta."},409);
  if (action === "status") {
    const item = await ensureItem(body.checklist_item_id);
    const next = String(body.status || "");
    const allowed = ["pending","in_progress","resolved"];
    if (!item || Number(item.active)!==1) return resposta({sucesso:false,mensagem:"Item não encontrado ou inativo."},404);
    if (!allowed.includes(next)) return resposta({sucesso:false,mensagem:"Status inválido."},400);
    const previous = String(item.execution_status || "pending");
    const justification = String(body.justification || "").trim();
    if (previous === "resolved" && next !== "resolved" && justification.length < 5) return resposta({sucesso:false,mensagem:"Informe uma justificativa com pelo menos 5 caracteres para reabrir o item."},400);
    if (previous === next) return resposta({sucesso:true,mensagem:"O item já está neste status."});
    const updated = await env.DB.prepare(`UPDATE checklist_items SET execution_status=?,resolved_by=?,resolved_at=CASE WHEN ?='resolved' THEN CURRENT_TIMESTAMP ELSE NULL END,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE checklist_item_id=? AND checklist_id=? AND execution_status=?`).bind(next,next==='resolved'?actorId:null,next,actorId,item.checklist_item_id,checklistId,previous).run();
    if (!updated.meta?.changes) return resposta({sucesso:false,mensagem:"Este item foi atualizado por outra pessoa agora. Atualize a página e tente novamente."},409);
    const detail = next==='resolved' ? "Item marcado como resolvido." : (previous==='resolved' ? `Item reaberto. Justificativa: ${justification}` : `Status alterado de ${previous} para ${next}.`);
    await audit(item.checklist_item_id,"status_changed",detail,previous,next);
    return resposta({sucesso:true,mensagem:"Status atualizado."});
  }
  if (action === "observar") {
    const item = await ensureItem(body.checklist_item_id);
    const note = String(body.observation || "").trim();
    if (!item || Number(item.active)!==1) return resposta({sucesso:false,mensagem:"Item não encontrado ou inativo."},404);
    if (!note || note.length>3000) return resposta({sucesso:false,mensagem:"A observação é obrigatória e deve ter até 3.000 caracteres."},400);
    await audit(item.checklist_item_id,"observation_added",note);
    return resposta({sucesso:true,mensagem:"Observação registrada."});
  }
  if (action === "historico") {
    const item = await ensureItem(body.checklist_item_id);
    if (!item) return resposta({sucesso:false,mensagem:"Item não encontrado."},404);
    const [history,attachments] = await Promise.all([
      env.DB.prepare(`SELECT history_id,actor_name,actor_email,action,details,previous_status,new_status,created_at FROM checklist_history WHERE checklist_item_id=? ORDER BY history_id DESC LIMIT 200`).bind(item.checklist_item_id).all(),
      env.DB.prepare(`SELECT attachment_id,checklist_item_id,file_name,mime_type,file_size,uploaded_by_name,created_at FROM checklist_attachments WHERE checklist_item_id=? ORDER BY attachment_id DESC`).bind(item.checklist_item_id).all()
    ]);
    return resposta({sucesso:true,dados:{history:history.results||[],attachments:attachments.results||[]}});
  }
  if (action === "upload") {
    const item = await ensureItem(body.checklist_item_id);
    if (!item || Number(item.active)!==1) return resposta({sucesso:false,mensagem:"Item não encontrado ou inativo."},404);
    if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) return resposta({sucesso:false,mensagem:"Integração segura com Google Drive não configurada no Worker. Confira GAS_WEBAPP_URL e GAS_UPLOAD_SECRET."},503);
    const fileName = String(body.file_name || "anexo").replace(/[\\/\r\n\0]/g,"_").slice(0,180);
    const mime = String(body.mime_type || "application/octet-stream").toLowerCase();
    const base64 = String(body.file_base64 || "");
    const allowedMimes = ["application/pdf","image/jpeg","image/png"];
    if (!allowedMimes.includes(mime)) return resposta({sucesso:false,mensagem:"Formato não permitido. Envie PDF, JPG ou PNG."},400);
    if (!base64 || base64.length > 7_000_000) return resposta({sucesso:false,mensagem:"Arquivo vazio ou maior que 5 MB."},400);
    let bytes;
    try { const binary=atob(base64); bytes=Uint8Array.from(binary,ch=>ch.charCodeAt(0)); } catch { return resposta({sucesso:false,mensagem:"Arquivo inválido."},400); }
    if (!bytes.length || bytes.length > 5*1024*1024) return resposta({sucesso:false,mensagem:"O anexo deve ter no máximo 5 MB."},400);
    const startsWith = (signature) => signature.every((value,index)=>bytes[index]===value);
    const validSignature = mime === "application/pdf" ? startsWith([0x25,0x50,0x44,0x46,0x2D]) : mime === "image/jpeg" ? startsWith([0xFF,0xD8,0xFF]) : startsWith([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A]);
    if (!validSignature) return resposta({sucesso:false,mensagem:"O conteúdo do arquivo não corresponde ao formato informado."},400);
    const payload = {action:"uploadChecklistAttachmentWorker",internalSecret:env.GAS_UPLOAD_SECRET,eventId:checklist.event_id,checklistId,itemId:item.checklist_item_id,fileName,mimeType:mime,fileBase64:base64};
    let upstream, raw, result;
    try {
      upstream = await fetch(env.GAS_WEBAPP_URL,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify(payload),redirect:"follow"});
      raw = await upstream.text();
      try { result = JSON.parse(raw); } catch (_) { return resposta({sucesso:false,mensagem:"O Google Apps Script retornou uma resposta inválida ao enviar o anexo."},502); }
    } catch(error) {
      console.error("ERRO NO UPLOAD DO ANEXO DO CHECKLIST:",error?.message||String(error));
      return resposta({sucesso:false,mensagem:"Falha na comunicação com o Google Drive."},502);
    }
    if (!upstream.ok || !result.sucesso || !result.dados?.fileId) return resposta({sucesso:false,mensagem:result.mensagem||"Não foi possível salvar o anexo no Google Drive."},502);
    const attachmentId = crypto.randomUUID();
    // A coluna r2_key foi mantida para compatibilidade com a migração já aplicada; agora armazena drive:<fileId>.
    const storageRef = `drive:${result.dados.fileId}`;
    const historyId = await audit(item.checklist_item_id,"attachment_added",`Anexo adicionado: ${fileName}`);
    await env.DB.prepare(`INSERT INTO checklist_attachments (attachment_id,checklist_id,checklist_item_id,event_id,r2_key,file_name,mime_type,file_size,uploaded_by,uploaded_by_name,history_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`).bind(attachmentId,checklistId,item.checklist_item_id,checklist.event_id,storageRef,fileName,mime,bytes.length,actorId,actorName,historyId).run();
    return resposta({sucesso:true,mensagem:"Anexo enviado ao Google Drive.",dados:{attachment_id:attachmentId}});
  }
  return resposta({sucesso:false,mensagem:"Ação de checklist inválida."},400);
}

async function obterAnexoChecklist(request, env) {
  const body = await request.json().catch(()=>({}));
  const admin = await validarSessao(body.token,env);
  if (!admin) return resposta({sucesso:false,mensagem:"Sessão inválida ou expirada."},401);
  const id = String(body.attachment_id || "");
  const file = await env.DB.prepare(`SELECT a.*,c.status AS checklist_status FROM checklist_attachments a INNER JOIN checklists c ON c.checklist_id=a.checklist_id WHERE a.attachment_id=? LIMIT 1`).bind(id).first();
  if (!file) return resposta({sucesso:false,mensagem:"Anexo não encontrado."},404);
  if (!(await acessoEventoPermitido(admin,file.event_id,env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento."},403);
  const download = body.download === true;
  const storageRef = String(file.r2_key || "");
  if (storageRef.startsWith("drive:")) {
    if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) return resposta({sucesso:false,mensagem:"Integração com Google Drive não configurada no Worker."},503);
    const fileId = storageRef.slice(6);
    try {
      const upstream = await fetch(env.GAS_WEBAPP_URL,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify({action:"getChecklistAttachmentWorker",internalSecret:env.GAS_UPLOAD_SECRET,fileId}),redirect:"follow"});
      const raw = await upstream.text(); let result;
      try { result = JSON.parse(raw); } catch (_) { return resposta({sucesso:false,mensagem:"O Google Apps Script retornou uma resposta inválida ao consultar o anexo."},502); }
      if (!upstream.ok || !result.sucesso || !result.dados?.base64) return resposta({sucesso:false,mensagem:result.mensagem||"Não foi possível obter o anexo no Google Drive."},502);
      const dados = result.dados, binary = atob(dados.base64), bytes = new Uint8Array(binary.length);
      for (let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
      const mime = String(dados.mimeType || file.mime_type || "application/octet-stream").toLowerCase();
      const safeName = String(dados.nome || file.file_name || "anexo").replace(/[\r\n\"\\]/g,"_");
      const inline = !download && (mime === "application/pdf" || mime.startsWith("image/"));
      const headers = new Headers(CORS_HEADERS);
      headers.set("Content-Type",mime);
      headers.set("Content-Length",String(bytes.length));
      headers.set("Content-Disposition",`${inline?"inline":"attachment"}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`);
      headers.set("Cache-Control","private, no-store, max-age=0");
      headers.set("X-Content-Type-Options","nosniff");
      return new Response(bytes,{status:200,headers});
    } catch(error) {
      console.error("ERRO AO OBTER ANEXO DO CHECKLIST NO DRIVE:",error?.message||String(error));
      return resposta({sucesso:false,mensagem:"Falha na comunicação com o Google Drive."},502);
    }
  }
  // Compatibilidade com anexos antigos armazenados no R2, caso existam.
  if (!env.CHECKLIST_FILES || typeof env.CHECKLIST_FILES.get !== "function") return resposta({sucesso:false,mensagem:"Anexo antigo não encontrado no armazenamento configurado."},503);
  const object = await env.CHECKLIST_FILES.get(storageRef);
  if (!object) return resposta({sucesso:false,mensagem:"Arquivo não encontrado no armazenamento."},404);
  const safeName = String(file.file_name || "anexo").replace(/[\r\n\"]/g,"_").replace(/[^\x20-\x7E]/g,"_");
  return new Response(object.body,{status:200,headers:{...CORS_HEADERS,"Content-Type":file.mime_type || "application/octet-stream","Content-Length":String(file.file_size || object.size || 0),"Content-Disposition":`${download?'attachment':'inline'}; filename="${safeName}"`,"Cache-Control":"private, no-store"}});
}

async function gerenciarUsuarios(request, env) {
  const body = await request.json();
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);
  if (Number(admin.is_superadmin || 0) !== 1) return resposta({ sucesso: false, mensagem: "Apenas o administrador principal pode gerenciar usuários." }, 403);

  const action = String(body.action || "listar");
  if (action === "listar") {
    const [usuarios, eventos] = await Promise.all([
      env.DB.prepare(`SELECT id, name, email, active, is_superadmin, COALESCE(kit_pickup_only, 0) AS kit_pickup_only, created_at FROM admins ORDER BY name`).all(),
      env.DB.prepare(`SELECT id, name, type, active FROM events ORDER BY name`).all()
    ]);
    const acessos = await env.DB.prepare(`SELECT admin_id, event_id FROM admin_event_access`).all();
    const porUsuario = new Map();
    for (const item of (acessos.results || [])) {
      if (!porUsuario.has(item.admin_id)) porUsuario.set(item.admin_id, []);
      porUsuario.get(item.admin_id).push(item.event_id);
    }
    return resposta({ sucesso: true, dados: {
      usuarios: (usuarios.results || []).map(u => ({
        id: u.id, nome: u.name, email: u.email,
        ativo: Number(u.active) === 1 ? "SIM" : "NÃO",
        criadoEm: u.created_at || "",
        isSuperadmin: Number(u.is_superadmin || 0) === 1,
        kitPickupOnly: Number(u.kit_pickup_only || 0) === 1,
        eventos: Number(u.is_superadmin || 0) === 1 ? (eventos.results || []).map(e => e.id) : (porUsuario.get(u.id) || [])
      })),
      eventos: eventos.results || []
    }});
  }

  if (action === "criar") {
    const nome = String(body.nome || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const senha = String(body.senha || "");
    const eventos = Array.isArray(body.eventos) ? [...new Set(body.eventos.map(x => String(x)))] : [];
    const kitPickupOnly = body.kitPickupOnly === true ? 1 : 0;
    if (!nome || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return resposta({ sucesso: false, mensagem: "Informe um nome e um e-mail válido." }, 400);
    if (senha.length < 6) return resposta({ sucesso: false, mensagem: "A senha deve ter pelo menos 6 caracteres." }, 400);
    if (!eventos.length) return resposta({ sucesso: false, mensagem: "Selecione ao menos um evento para o usuário." }, 400);
    const existentes = await env.DB.prepare(`SELECT id FROM events WHERE id IN (${eventos.map(() => "?").join(",")}) AND active = 1`).bind(...eventos).all();
    if ((existentes.results || []).length !== eventos.length) return resposta({ sucesso: false, mensagem: "Um ou mais eventos selecionados não existem ou estão inativos." }, 400);
    const duplicado = await env.DB.prepare(`SELECT id FROM admins WHERE lower(email) = ? LIMIT 1`).bind(email).first();
    if (duplicado) return resposta({ sucesso: false, mensagem: "Já existe um usuário cadastrado com esse e-mail." }, 409);
    const id = crypto.randomUUID();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const saltHex = bytesParaHex(salt);
    const hash = await gerarHashSenha(senha, salt);
    const statements = [env.DB.prepare(`INSERT INTO admins (id, name, email, password_hash, password_salt, active, is_superadmin, kit_pickup_only, created_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?, CURRENT_TIMESTAMP)`).bind(id, nome, email, hash, saltHex, kitPickupOnly)];
    for (const eventId of eventos) statements.push(env.DB.prepare(`INSERT INTO admin_event_access (admin_id, event_id) VALUES (?, ?)`).bind(id, eventId));
    await env.DB.batch(statements);
    return resposta({ sucesso: true, dados: { id } });
  }

  if (action === "alterarSenha") {
    const id = String(body.id || "");
    const senha = String(body.senha || "");
    const eventos = Array.isArray(body.eventos) ? [...new Set(body.eventos.map(x => String(x)))] : null;
    if (!id) return resposta({ sucesso: false, mensagem: "Usuário inválido." }, 400);
    if (senha && senha.length < 6) return resposta({ sucesso: false, mensagem: "A senha deve ter pelo menos 6 caracteres." }, 400);
    if (!eventos || !eventos.length) return resposta({ sucesso: false, mensagem: "Selecione ao menos um evento para o usuário." }, 400);
    const alvo = await env.DB.prepare(`SELECT id, is_superadmin, COALESCE(kit_pickup_only, 0) AS kit_pickup_only FROM admins WHERE id = ?`).bind(id).first();
    if (!alvo) return resposta({ sucesso: false, mensagem: "Usuário não encontrado." }, 404);
    if (Number(alvo.is_superadmin || 0) === 1) return resposta({ sucesso: false, mensagem: "O acesso do administrador principal não pode ser alterado por este formulário." }, 403);
    const existentes = await env.DB.prepare(`SELECT id FROM events WHERE id IN (${eventos.map(() => "?").join(",")}) AND active = 1`).bind(...eventos).all();
    if ((existentes.results || []).length !== eventos.length) return resposta({ sucesso: false, mensagem: "Um ou mais eventos selecionados não existem ou estão inativos." }, 400);
    const kitPickupOnly = typeof body.kitPickupOnly === "boolean" ? (body.kitPickupOnly ? 1 : 0) : Number(alvo.kit_pickup_only || 0);
    const statements = [
      env.DB.prepare(`DELETE FROM admin_event_access WHERE admin_id = ?`).bind(id),
      env.DB.prepare(`DELETE FROM sessions WHERE admin_id = ?`).bind(id),
      env.DB.prepare(`UPDATE admins SET kit_pickup_only = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(kitPickupOnly, id)
    ];
    if (senha) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const hash = await gerarHashSenha(senha, salt);
      statements.push(env.DB.prepare(`UPDATE admins SET password_hash = ?, password_salt = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(hash, bytesParaHex(salt), id));
    }
    for (const eventId of eventos) statements.push(env.DB.prepare(`INSERT INTO admin_event_access (admin_id, event_id) VALUES (?, ?)`).bind(id, eventId));
    await env.DB.batch(statements);
    return resposta({ sucesso: true, dados: { atualizado: true, senhaAlterada: Boolean(senha), eventos } });
  }

  return resposta({ sucesso: false, mensagem: "Ação de usuário inválida." }, 400);
}


async function fazerLogout(request, env) {

  const body = await request.json();

  const token = body.token;



  if (token && typeof token === "string") {

    const tokenHash = await gerarHashToken(token);



    await env.DB.prepare(`

      DELETE FROM sessions WHERE token_hash = ?

    `).bind(tokenHash).run();

  }



  return resposta({

    sucesso: true,

    dados: { logout: true }

  });

}



async function verificarSessao(request, env) {

  const body = await request.json();

  const admin = await validarSessao(body.token, env);



  if (!admin) {

    return resposta({

      sucesso: false,

      mensagem: "Sessão inválida ou expirada."

    }, 401);

  }



  const eventosPermitidos = await obterEventosPermitidos(admin, env);
  return resposta({
    sucesso: true,
    dados: {
      administrador: {
        id: admin.id,
        nome: admin.name,
        email: admin.email,
        isSuperadmin: Number(admin.is_superadmin || 0) === 1,
        kitPickupOnly: Number(admin.kit_pickup_only || 0) === 1,
        eventos: eventosPermitidos
      }
    }
  });

}








async function obterDashboard(request, env) {

  const body = await request.json();



  const admin = await validarSessao(body.token, env);



  if (!admin) {

    return resposta({

      sucesso: false,

      mensagem: "Sessão inválida ou expirada."

    }, 401);

  }



  const evento = String(body.evento || "")

    .trim()

    .toUpperCase();



  if (!evento || evento.length > 100) {

    return resposta({

      sucesso: false,

      mensagem: "Evento inválido."

    }, 400);

  }



  const [indicadores, configuracao] = await Promise.all([

    env.DB.prepare(`

      SELECT

        COUNT(*) AS total,



        SUM(

          CASE

            WHEN UPPER(TRIM(payment_status)) = 'PENDENTE'

            THEN 1 ELSE 0

          END

        ) AS pagamento_pendente,



        SUM(

          CASE

            WHEN UPPER(TRIM(payment_status)) = 'PAGO'

            THEN 1 ELSE 0

          END

        ) AS pagamento_pago,



        SUM(

          CASE

            WHEN UPPER(TRIM(registration_status)) = 'PENDENTE'

            THEN 1 ELSE 0

          END

        ) AS inscricao_pendente,



        SUM(

          CASE

            WHEN UPPER(TRIM(registration_status)) = 'CONFIRMADO'

            THEN 1 ELSE 0

          END

        ) AS confirmados,



        SUM(

          CASE

            WHEN UPPER(TRIM(registration_status)) = 'CANCELADO'
              OR UPPER(TRIM(payment_status)) = 'CANCELADO'

            THEN 1 ELSE 0

          END

        ) AS cancelados,



        COALESCE(

          SUM(

            CASE

              WHEN UPPER(TRIM(payment_status)) = 'PAGO'

              THEN amount_cents ELSE 0

            END

          ), 0

        ) AS arrecadado_centavos,



        COALESCE(

          SUM(

            CASE

              WHEN UPPER(TRIM(payment_status)) = 'PENDENTE'

              THEN amount_cents ELSE 0

            END

          ), 0

        ) AS receber_centavos



      FROM registrations

      WHERE event_id = ?

    `).bind(evento).first(),



    env.DB.prepare(`

      SELECT setting_value

      FROM settings

      WHERE event_id = ?

        AND setting_key = 'ValorInscricao'

      LIMIT 1

    `).bind(evento).first()

  ]);



  let valorInscricao = Number(

    String(configuracao?.setting_value ?? "")

      .trim()

      .replace(",", ".")

  );



  if (!Number.isFinite(valorInscricao) || valorInscricao <= 0) {

    valorInscricao = VALOR_INSCRICAO_PADRAO;

  }



  const arrecadado =

    Number(indicadores.arrecadado_centavos || 0) / 100;



  const aReceber =

    Number(indicadores.receber_centavos || 0) / 100;



  return resposta({

    sucesso: true,

    dados: {

      totalInscritos: Number(indicadores.total || 0),



      pagamentos: {

        pendentes: Number(indicadores.pagamento_pendente || 0),

        pagos: Number(indicadores.pagamento_pago || 0)

      },



      inscricoes: {

        pendentes: Number(indicadores.inscricao_pendente || 0),

        confirmadas: Number(indicadores.confirmados || 0)

      },



      canceladas: Number(indicadores.cancelados || 0),



      financeiro: {

        valorInscricao,

        arrecadado,

        aReceber,

        totalPotencial: arrecadado + aReceber

      }

    }

  });

}










async function obterInscricoes(request, env) {

  try {

    const body = await request.json();



    const admin = await validarSessao(body.token, env);



    if (!admin) {

      return resposta({

        sucesso: false,

        mensagem: "Sessão inválida ou expirada."

      }, 401);

    }



    const evento = String(

      body.evento || ""

    ).trim().toUpperCase();



    if (!evento || evento.length > 100) {

      return resposta({

        sucesso: false,

        mensagem: "Evento inválido."

      }, 400);

    }



    const resultado = await env.DB.prepare(`

      SELECT

        id,

        registration_number,

        plate_number,

        name,

        cpf,

        email,

        phone,

        category_name,

        payment_status,

        registration_status,

        amount_cents,
        is_courtesy,

        created_at,

        notes,

        order_nsu,

        payment_method,

        transaction_nsu,

        payment_proof_key,

        payment_date,

        checkout_url,

        birth_date,

        state,

        city,

        pcd,

        team,

        event_id,
        sex,
        pair_id,
        event_id

      FROM registrations

      WHERE event_id = ?

      ORDER BY created_at DESC

    `)

      .bind(evento)

      .all();



    const registrosEvento = resultado.results || [];
    const inscricoes = registrosEvento.map(item => {
      const grupo = item.pair_id ? registrosEvento.filter(x => x.pair_id === item.pair_id) : [item];
      const principal = item.pair_id
        ? (grupo.find(x => String(x.registration_number || "").endsWith("-1")) || grupo.find(x => Number(x.amount_cents || 0) > 0) || item)
        : item;
      const cadastroDuplaCompleto = Boolean(item.pair_id && grupo.length === 2 && grupo.every(x =>
        x.email && x.phone && x.birth_date && x.sex && x.state && x.city
      ));
      const duplaCompleta = Boolean(item.pair_id && cadastroDuplaCompleto &&
        grupo.every(x => String(x.payment_status || "").toUpperCase() === "PAGO"));
      const situacaoPagamentoDupla = !item.pair_id ? "" :
        grupo.length===2 && grupo.every(x=>String(x.payment_status||"").toUpperCase()==="PAGO")
          ? "PAGO TOTAL"
          : grupo.some(x=>String(x.payment_status||"").toUpperCase()==="PAGO")
            ? "PAGAMENTO PARCIAL"
            : "AGUARDANDO PAGAMENTO";
      return ({
      id: item.id,



      numeroInscricao: item.registration_number,
      numeroPlaca: item.plate_number == null ? "" : String(item.plate_number),

      nome: item.name,

      cpf: item.cpf,

      email: item.email,

      telefone: item.phone,



      categoria: item.category_name,



      pagamento: item.payment_status,
      pagamentoDupla: situacaoPagamentoDupla,
      duplaCompleta,
      statusInscricao: item.pair_id ? (duplaCompleta ? "Confirmado" : "Pendente") : item.registration_status,



      valor: Number(item.amount_cents || 0) / 100,
      cortesia: Number(item.is_courtesy || 0) === 1,



      dataInscricao: item.created_at,

      observacao: item.notes || "",



      orderNsu: item.order_nsu || "",

      formaPagamento: item.payment_method || "",

      transactionNsu: item.transaction_nsu || "",



      receiptUrl: item.payment_proof_key || "",



      dataPagamento: item.payment_date || "",

      checkoutUrl: item.checkout_url || "",



      dataNascimento: item.birth_date || "",

      estado: item.state || "",

      cidade: item.city || "",

      pcd: item.pcd || "",

      equipe: item.team || "",



      evento: item.event_id,
      sexo: item.sex || "",
      pairId: item.pair_id || ""
    });
    });



    return resposta({

      sucesso: true,

      dados: {

        inscricoes

      }

    });



  } catch (erro) {

    console.error(

      "ERRO AO CONSULTAR INSCRIÇÕES:",

      erro?.message || String(erro),

      erro?.stack || ""

    );



    return resposta({

      sucesso: false,

      mensagem: "Erro ao consultar inscrições."

    }, 500);

  }

}












/* =====================================================
   DETALHE DE INSCRIÇÃO
   ===================================================== */
async function uploadDocumentoInscricaoDrive(env, body, numero) {
  if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) throw new Error("Integração segura com Google Drive não configurada no Worker.");
  const payload = {
    action: "uploadAnexoInscricaoWorker", internalSecret: env.GAS_UPLOAD_SECRET,
    evento: body.evento, numero, nome: body.nome, mimeType: body.mimeType,
    arquivoBase64: body.arquivoBase64, tipoDocumento: body.tipo,
    nomeAtleta: body.nomeAtleta, cpf: body.cpf
  };
  const upstream = await fetch(env.GAS_WEBAPP_URL, { method:"POST", headers:{"Content-Type":"text/plain;charset=utf-8"}, body:JSON.stringify(payload), redirect:"follow" });
  const raw = await upstream.text();
  let result; try { result = JSON.parse(raw); } catch (_) { throw new Error("O Google Apps Script retornou uma resposta inválida no envio do documento."); }
  if (!upstream.ok || !result.sucesso || !result.dados?.fileId) throw new Error(result.mensagem || "Não foi possível salvar o documento no Google Drive.");
  return result.dados;
}


let colunaIdadeMinimaCategoriasPromise = null;
let colunaCodigoAcessoPromise = null;
async function garantirColunaCodigoAcesso(env) {
  if (!colunaCodigoAcessoPromise) {
    colunaCodigoAcessoPromise = (async () => {
      const cols = await env.DB.prepare("PRAGMA table_info(registrations)").all();
      if (!(cols.results || []).some(x => x.name === "access_token_hash")) {
        try { await env.DB.prepare("ALTER TABLE registrations ADD COLUMN access_token_hash TEXT").run(); }
        catch (e) {
          const check = await env.DB.prepare("PRAGMA table_info(registrations)").all();
          if (!(check.results || []).some(x => x.name === "access_token_hash")) throw e;
        }
      }
    })().catch(e => { colunaCodigoAcessoPromise = null; throw e; });
  }
  return colunaCodigoAcessoPromise;
}
async function validarCodigoAcessoRegistro(registro, codigo) {
  const valor = String(codigo || "").trim();
  if (!registro?.access_token_hash || !/^[a-f0-9]{64}$/i.test(valor)) return false;
  return compararHashes(String(registro.access_token_hash), await gerarHashToken(valor));
}

let limitesInscricoesSchemaPromise = null;
async function garantirLimitesInscricoesSchema(env) {
  if (!limitesInscricoesSchemaPromise) {
    limitesInscricoesSchemaPromise = (async () => {
      for (const tabela of ["events", "categories"]) {
        const info = await env.DB.prepare(`PRAGMA table_info(${tabela})`).all();
        if (!(info.results || []).some(c => c.name === "max_registrations")) {
          try { await env.DB.prepare(`ALTER TABLE ${tabela} ADD COLUMN max_registrations INTEGER`).run(); }
          catch (e) {
            const atual = await env.DB.prepare(`PRAGMA table_info(${tabela})`).all();
            if (!(atual.results || []).some(c => c.name === "max_registrations")) throw e;
          }
        }
      }
      await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_registrations_capacity_event ON registrations(event_id, payment_status, registration_status)").run();
      await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_registrations_capacity_category ON registrations(event_id, category_id, payment_status, registration_status)").run();

      // A ocupação considera pagamentos confirmados; cada novo cadastro valida previamente todas as vagas necessárias.
      await env.DB.prepare("DROP TRIGGER IF EXISTS trg_registration_capacity_insert").run();
      await env.DB.prepare("DROP TRIGGER IF EXISTS trg_registration_capacity_update").run();
      await env.DB.prepare("DROP TRIGGER IF EXISTS trg_registration_capacity_reservation_insert").run();
      await env.DB.prepare(`
        CREATE TRIGGER trg_registration_capacity_reservation_insert
        BEFORE INSERT ON registrations
        BEGIN
          SELECT CASE WHEN (SELECT max_registrations FROM events WHERE id=NEW.event_id) IS NOT NULL
            AND (
              (SELECT COUNT(*) FROM registrations WHERE event_id=NEW.event_id AND pair_id IS NULL
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + (SELECT COUNT(DISTINCT pair_id) * 2 FROM registrations WHERE event_id=NEW.event_id AND pair_id IS NOT NULL
                AND (NEW.pair_id IS NULL OR pair_id <> NEW.pair_id)
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + CASE WHEN NEW.pair_id IS NULL THEN 1 ELSE 2 END
            ) > (SELECT max_registrations FROM events WHERE id=NEW.event_id)
            THEN RAISE(ABORT, 'LIMITE_EVENTO_ATINGIDO') END;
          SELECT CASE WHEN (SELECT max_registrations FROM categories WHERE id=NEW.category_id AND event_id=NEW.event_id) IS NOT NULL
            AND (
              (SELECT COUNT(*) FROM registrations WHERE event_id=NEW.event_id AND category_id=NEW.category_id AND pair_id IS NULL
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + (SELECT COUNT(DISTINCT pair_id) * 2 FROM registrations WHERE event_id=NEW.event_id AND category_id=NEW.category_id AND pair_id IS NOT NULL
                AND (NEW.pair_id IS NULL OR pair_id <> NEW.pair_id)
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + CASE WHEN NEW.pair_id IS NULL THEN 1 ELSE 2 END
            ) > (SELECT max_registrations FROM categories WHERE id=NEW.category_id AND event_id=NEW.event_id)
            THEN RAISE(ABORT, 'LIMITE_CATEGORIA_ATINGIDO') END;
        END
      `).run();
      await env.DB.prepare(`
        CREATE TRIGGER trg_registration_capacity_insert
        BEFORE INSERT ON registrations
        WHEN UPPER(COALESCE(NEW.payment_status,'')) = 'PAGO'
          AND UPPER(COALESCE(NEW.registration_status,'')) NOT IN ('CANCELADO','CANCELADA')
        BEGIN
          SELECT CASE WHEN (SELECT max_registrations FROM events WHERE id=NEW.event_id) IS NOT NULL
            AND (
              (SELECT COUNT(*) FROM registrations WHERE event_id=NEW.event_id AND pair_id IS NULL
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + (SELECT COUNT(DISTINCT pair_id) * 2 FROM registrations WHERE event_id=NEW.event_id AND pair_id IS NOT NULL
                AND (NEW.pair_id IS NULL OR pair_id <> NEW.pair_id)
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + CASE WHEN NEW.pair_id IS NULL THEN 1 ELSE 2 END
            ) > (SELECT max_registrations FROM events WHERE id=NEW.event_id)
            THEN RAISE(ABORT, 'LIMITE_EVENTO_ATINGIDO') END;
          SELECT CASE WHEN (SELECT max_registrations FROM categories WHERE id=NEW.category_id AND event_id=NEW.event_id) IS NOT NULL
            AND (
              (SELECT COUNT(*) FROM registrations WHERE event_id=NEW.event_id AND category_id=NEW.category_id AND pair_id IS NULL
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + (SELECT COUNT(DISTINCT pair_id) * 2 FROM registrations WHERE event_id=NEW.event_id AND category_id=NEW.category_id AND pair_id IS NOT NULL
                AND (NEW.pair_id IS NULL OR pair_id <> NEW.pair_id)
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + CASE WHEN NEW.pair_id IS NULL THEN 1 ELSE 2 END
            ) > (SELECT max_registrations FROM categories WHERE id=NEW.category_id AND event_id=NEW.event_id)
            THEN RAISE(ABORT, 'LIMITE_CATEGORIA_ATINGIDO') END;
        END
      `).run();
      await env.DB.prepare(`
        CREATE TRIGGER trg_registration_capacity_update
        BEFORE UPDATE OF event_id, category_id, registration_status, payment_status ON registrations
        WHEN UPPER(COALESCE(NEW.payment_status,'')) = 'PAGO'
          AND UPPER(COALESCE(OLD.payment_status,'')) = 'PAGO'
          AND UPPER(COALESCE(NEW.registration_status,'')) NOT IN ('CANCELADO','CANCELADA')
          AND (
            NEW.event_id <> OLD.event_id
            OR NEW.category_id <> OLD.category_id
            OR UPPER(COALESCE(OLD.registration_status,'')) IN ('CANCELADO','CANCELADA')
          )
        BEGIN
          SELECT CASE WHEN (SELECT max_registrations FROM events WHERE id=NEW.event_id) IS NOT NULL
            AND (
              (SELECT COUNT(*) FROM registrations WHERE event_id=NEW.event_id AND id<>OLD.id AND pair_id IS NULL
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + (SELECT COUNT(DISTINCT pair_id) * 2 FROM registrations WHERE event_id=NEW.event_id AND pair_id IS NOT NULL
                AND (NEW.pair_id IS NULL OR pair_id <> NEW.pair_id)
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + CASE WHEN NEW.pair_id IS NULL THEN 1 ELSE 2 END
            ) > (SELECT max_registrations FROM events WHERE id=NEW.event_id)
            THEN RAISE(ABORT, 'LIMITE_EVENTO_ATINGIDO') END;
          SELECT CASE WHEN (SELECT max_registrations FROM categories WHERE id=NEW.category_id AND event_id=NEW.event_id) IS NOT NULL
            AND (
              (SELECT COUNT(*) FROM registrations WHERE event_id=NEW.event_id AND category_id=NEW.category_id AND id<>OLD.id AND pair_id IS NULL
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + (SELECT COUNT(DISTINCT pair_id) * 2 FROM registrations WHERE event_id=NEW.event_id AND category_id=NEW.category_id AND pair_id IS NOT NULL
                AND (NEW.pair_id IS NULL OR pair_id <> NEW.pair_id)
                AND UPPER(COALESCE(payment_status,''))='PAGO'
                AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA'))
              + CASE WHEN NEW.pair_id IS NULL THEN 1 ELSE 2 END
            ) > (SELECT max_registrations FROM categories WHERE id=NEW.category_id AND event_id=NEW.event_id)
            THEN RAISE(ABORT, 'LIMITE_CATEGORIA_ATINGIDO') END;
        END
      `).run();
    })().catch(e => { limitesInscricoesSchemaPromise = null; throw e; });
  }
  return limitesInscricoesSchemaPromise;
}

async function garantirColunaIdadeMinimaCategorias(env) {
  if (!colunaIdadeMinimaCategoriasPromise) {
    colunaIdadeMinimaCategoriasPromise = (async () => {
      const cols = await env.DB.prepare("PRAGMA table_info(categories)").all();
      if (!(cols.results || []).some(x => x.name === "min_age")) {
        try { await env.DB.prepare("ALTER TABLE categories ADD COLUMN min_age INTEGER").run(); }
        catch (e) { const check = await env.DB.prepare("PRAGMA table_info(categories)").all(); if (!(check.results || []).some(x => x.name === "min_age")) throw e; }
      }
    })().catch(e => { colunaIdadeMinimaCategoriasPromise = null; throw e; });
  }
  return colunaIdadeMinimaCategoriasPromise;
}
function calcularIdadeNaData_(nascimento, referencia) {
  const n=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(nascimento||""));
  const r=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(referencia||"").slice(0,10));
  if(!n||!r)return null;
  const [a,m,d]=n.slice(1).map(Number),[ar,mr,dr]=r.slice(1).map(Number);
  const dn=new Date(Date.UTC(a,m-1,d)),de=new Date(Date.UTC(ar,mr-1,dr));
  if(dn.getUTCFullYear()!==a||dn.getUTCMonth()!==m-1||dn.getUTCDate()!==d||de.getUTCFullYear()!==ar||de.getUTCMonth()!==mr-1||de.getUTCDate()!==dr||dn>de)return null;
  let idade=ar-a;if(mr<m||(mr===m&&dr<d))idade--;return idade;
}
async function cadastrarInscricaoD1(request, env) {
  await garantirLimitesInscricoesSchema(env);
  await garantirColunaIdadeMinimaCategorias(env);
  await garantirColunaCodigoAcesso(env);
  const body = await request.json();
  const isPublic = new URL(request.url).pathname === "/public/registrations";
  const admin = isPublic ? null : await validarSessao(body.token, env);

  if (isPublic && (body.privacyPolicyAccepted !== true || body.privacyPolicyVersion !== PRIVACY_POLICY_VERSION)) {
    return resposta({ sucesso: false, mensagem: "Leia a Política de Privacidade e confirme sua ciência para continuar." }, 400);
  }

  if (!isPublic && !admin) {
    return resposta({
      sucesso: false,
      mensagem: "Sessão inválida ou expirada. Faça login novamente."
    }, 401);
  }

  // O portal público nunca pode conceder cortesia nem enviar observações administrativas.
  if (isPublic && (body.cortesia === true || String(body.cortesia || "").toLowerCase() === "true")) {
    return resposta({ sucesso: false, mensagem: "Cortesia disponível somente pelo administrativo." }, 403);
  }

  const evento = String(body.evento || "").trim().toUpperCase();
  const eventoExiste = await env.DB.prepare(
    "SELECT id, active, start_date, registration_end_date, event_date FROM events WHERE id=? LIMIT 1"
  ).bind(evento).first();

  if (!eventoExiste || (isPublic && Number(eventoExiste.active) !== 1)) {
    return resposta({
      sucesso: false,
      mensagem: "Evento não encontrado, inativo ou com inscrições indisponíveis."
    }, 400);
  }
  if (isPublic && !obterPeriodoInscricoes(eventoExiste).aberto) {
    const periodo = obterPeriodoInscricoes(eventoExiste);
    return resposta({ sucesso: false, mensagem: periodo.aguardandoAbertura ? "As inscrições ainda não foram abertas." : "O período de inscrições foi encerrado." }, 403);
  }

  const categoriaNome = String(body.categoria || "").trim();
  const cortesia = body.cortesia === true ||
    String(body.cortesia || "").toLowerCase() === "true";
  const observacaoOriginal = isPublic ? "" : String(body.observacao || "").trim();

  if (!categoriaNome) {
    return resposta({
      sucesso: false,
      mensagem: "Informe a categoria da inscrição."
    }, 400);
  }

  const categoria = await env.DB.prepare(`
    SELECT id,name,min_age,max_age,required_documents,is_local,participation_type,composition,route_id
    FROM categories
    WHERE event_id=? AND active=1 AND lower(name)=lower(?)
    LIMIT 1
  `).bind(evento, categoriaNome).first();

  if (!categoria) {
    return resposta({
      sucesso: false,
      mensagem: "Categoria não encontrada ou inativa para o evento selecionado."
    }, 404);
  }

  const categoriaDupla =
    String(categoria.participation_type || "INDIVIDUAL").toUpperCase() === "DUPLA";

  const normalizarSexo = valor => {
    const s = String(valor || "").trim().toUpperCase();
    if (["M", "MASCULINO", "HOMEM"].includes(s)) return "MASCULINO";
    if (["F", "FEMININO", "MULHER"].includes(s)) return "FEMININO";
    return "";
  };

  const normalizarTexto = valor =>
    String(valor || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toUpperCase();

  let atletas = [];

  if (categoriaDupla) {
    if (!Array.isArray(body.atletas) || body.atletas.length !== 2) {
      return resposta({
        sucesso: false,
        mensagem: "Para esta categoria, informe os dados dos dois atletas."
      }, 400);
    }

    atletas = body.atletas.map((a, indice) => ({
      nome: String(a.nome || "").trim(),
      cpfOriginal: String(a.cpf || "").trim(),
      cpf: String(a.cpf || "").replace(/\D/g, ""),
      email: String(a.email || "").trim(),
      telefone: String(a.telefone || a.phone || "").trim(),
      dataNascimento: String(a.dataNascimento || a.birth_date || "").trim(),
      sexo: normalizarSexo(a.sexo || a.sex),
      estado: String(a.estado || a.state || "").trim().toUpperCase(),
      cidade: String(a.cidade || a.city || "").trim(),
      pcd: String(a.pcd || "").trim().toUpperCase(),
      equipe: String(a.equipe || a.team || "").trim(),
      documentos: Array.isArray(a.documentos) ? a.documentos : [],
      indice: indice + 1
    }));
  } else {
    atletas = [{
      nome: String(body.nome || "").trim(),
      cpfOriginal: String(body.cpf || "").trim(),
      cpf: String(body.cpf || "").replace(/\D/g, ""),
      email: String(body.email || "").trim(),
      telefone: String(body.telefone || body.phone || "").trim(),
      dataNascimento: String(body.dataNascimento || body.birth_date || "").trim(),
      sexo: normalizarSexo(body.sexo || body.sex),
      estado: String(body.estado || body.state || "").trim().toUpperCase(),
      cidade: String(body.cidade || body.city || "").trim(),
      pcd: String(body.pcd || "").trim().toUpperCase(),
      equipe: String(body.equipe || body.team || "").trim(),
      documentos: Array.isArray(body.documentos) ? body.documentos : [],
      indice: 1
    }];
  }

  const idadeMinima=categoria.min_age==null?null:Number(categoria.min_age),idadeMaxima=categoria.max_age==null?null:Number(categoria.max_age);
  const dataEvento=String(eventoExiste.event_date||"").slice(0,10);
  if(isPublic&&!/^\d{4}-\d{2}-\d{2}$/.test(dataEvento))return resposta({sucesso:false,mensagem:"A data do evento não está configurada corretamente. Entre em contato com a organização."},500);
  for(const atleta of atletas){
    if(!isPublic||(atleta.indice===2&&categoriaDupla&&!atleta.dataNascimento))continue;
    const idade=calcularIdadeNaData_(atleta.dataNascimento,dataEvento);
    if(idade===null)return resposta({sucesso:false,mensagem:"Informe uma data de nascimento válida para o atleta "+atleta.indice+", anterior ou igual à data do evento."},400);
    if(idadeMinima!==null&&idade<idadeMinima)return resposta({sucesso:false,mensagem:"O atleta "+atleta.indice+" terá "+idade+" anos na data do evento e não atende à idade mínima de "+idadeMinima+" anos."},400);
    if(idadeMaxima!==null&&idade>idadeMaxima)return resposta({sucesso:false,mensagem:"O atleta "+atleta.indice+" terá "+idade+" anos na data do evento e não atende à idade máxima de "+idadeMaxima+" anos."},400);
  }

  for (const atleta of atletas) {
    if (isPublic && categoriaDupla && atleta.indice === 2) {
      if (!atleta.nome || !/^\d{11}$/.test(atleta.cpf) || !validarCpfWorker(atleta.cpf)) {
        return resposta({sucesso:false,mensagem:"Informe o nome e um CPF válido do Atleta 2."},400);
      }
      continue;
    }
    if (!atleta.nome || !atleta.email ||
        !/^\d{11}$/.test(atleta.cpf) ||
        !validarCpfWorker(atleta.cpf)) {
      return resposta({
        sucesso: false,
        mensagem: `Confira nome, e-mail e CPF do atleta ${atleta.indice}.`
      }, 400);
    }

    if (isPublic && (!categoriaDupla || atleta.indice === 1) && !atleta.sexo) {
      return resposta({ sucesso: false, mensagem: `Informe o sexo do atleta ${atleta.indice}.` }, 400);
    }
  }

  if (isPublic && !categoriaDupla) {
    const composicaoIndividual = normalizarTexto(categoria.composition);
    if (composicaoIndividual.includes("MASCULINA") && atletas[0].sexo !== "MASCULINO") return resposta({sucesso:false,mensagem:"Esta categoria é exclusiva para atletas do sexo masculino."},400);
    if (composicaoIndividual.includes("FEMININA") && atletas[0].sexo !== "FEMININO") return resposta({sucesso:false,mensagem:"Esta categoria é exclusiva para atletas do sexo feminino."},400);
  }

  if (categoriaDupla) {
    if (atletas[0].cpf === atletas[1].cpf) {
      return resposta({
        sucesso: false,
        mensagem: "Os dois atletas precisam ter CPFs diferentes."
      }, 400);
    }

    const composicao = normalizarTexto(categoria.composition);
    const sexos = atletas.map(a => a.sexo);

    if (composicao.includes("MASCULINA") && atletas[0].sexo !== "MASCULINO") {
      return resposta({sucesso:false,mensagem:"Esta categoria exige dois atletas do sexo masculino. Confira o sexo do Atleta 1."},400);
    }
    if (atletas[1].sexo && composicao.includes("MASCULINA") &&
        !sexos.every(s => s === "MASCULINO")) {
      return resposta({
        sucesso: false,
        mensagem: "Esta categoria exige dois atletas do sexo masculino."
      }, 400);
    }

    if (composicao.includes("FEMININA") && atletas[0].sexo !== "FEMININO") {
      return resposta({sucesso:false,mensagem:"Esta categoria exige duas atletas do sexo feminino. Confira o sexo do Atleta 1."},400);
    }
    if (atletas[1].sexo && composicao.includes("FEMININA") &&
        !sexos.every(s => s === "FEMININO")) {
      return resposta({
        sucesso: false,
        mensagem: "Esta categoria exige duas atletas do sexo feminino."
      }, 400);
    }

    if (atletas[1].sexo && composicao.includes("MISTA") &&
        !(sexos.includes("MASCULINO") && sexos.includes("FEMININO"))) {
      return resposta({
        sucesso: false,
        mensagem: "Esta categoria exige uma atleta e um atleta."
      }, 400);
    }
  }

  const categoriaLocal = Number(categoria.is_local) === 1;
  const obrigatorios = documentosCategoria(categoria.required_documents);

  if (categoriaLocal &&
      !obrigatorios.includes("COMPROVANTE_RESIDENCIA")) {
    obrigatorios.push("COMPROVANTE_RESIDENCIA");
  }

  let valorCentavos = 0;
  let loteAplicado = null;

  if (!cortesia) {
    const partesHoje = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Fortaleza",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());

    const hojeFortaleza =
      `${partesHoje.find(p => p.type === "year").value}-` +
      `${partesHoje.find(p => p.type === "month").value}-` +
      `${partesHoje.find(p => p.type === "day").value}`;

    const lote = await env.DB.prepare(`
      SELECT id,name,general_amount_cents,local_amount_cents,
             double_amount_cents,amount_cents
      FROM batches
      WHERE event_id=? AND active=1
        AND date(start_date)<=date(?)
        AND date(end_date)>=date(?)
      ORDER BY date(start_date) DESC, created_at DESC
      LIMIT 1
    `).bind(evento, hojeFortaleza, hojeFortaleza).first();

    if (!lote) {
      return resposta({
        sucesso: false,
        mensagem: "Não existe lote ativo para este evento na data de hoje."
      }, 400);
    }

    let precoPercurso = null;
    if (categoria.route_id) {
      precoPercurso = await env.DB.prepare(`
        SELECT general_amount_cents,local_amount_cents,double_amount_cents
        FROM batch_route_prices
        WHERE batch_id=? AND route_id=? AND event_id=? LIMIT 1
      `).bind(lote.id,categoria.route_id,evento).first();
      if (!precoPercurso) {
        return resposta({sucesso:false,mensagem:"O lote vigente ainda não possui preços configurados para o percurso desta categoria."},400);
      }
    }
    const tabelaPreco = precoPercurso || lote;
    valorCentavos = categoriaDupla
      ? Number(tabelaPreco.double_amount_cents ?? tabelaPreco.general_amount_cents ?? lote.amount_cents ?? 0)
      : (categoriaLocal
          ? Number(tabelaPreco.local_amount_cents ?? tabelaPreco.general_amount_cents ?? lote.amount_cents ?? 0)
          : Number(tabelaPreco.general_amount_cents ?? lote.amount_cents ?? 0));

    if (!Number.isFinite(valorCentavos) || valorCentavos <= 0) {
      return resposta({sucesso:false,mensagem:"O lote vigente não possui um valor válido para esta categoria e percurso."},400);
    }

    loteAplicado = {
      id:lote.id,nome:lote.name,
      percursoId:categoria.route_id || null,
      tipoValor:categoriaDupla ? "dupla" : (categoriaLocal ? "local" : "geral")
    };
  }

  const permitidos = new Set([
    "application/pdf",
    "image/jpeg",
    "image/png",
    "image/webp"
  ]);

  for (const atleta of atletas) {
    // O Atleta 2 conclui o cadastro e envia seus documentos posteriormente pela consulta de CPF.
    const atleta2CadastroPosterior = isPublic && categoriaDupla && atleta.indice === 2;
    if (atleta2CadastroPosterior && atleta.documentos.length) {
      return resposta({
        sucesso: false,
        mensagem: "Os documentos do Atleta 2 devem ser enviados na etapa de conclusão do cadastro por CPF."
      }, 400);
    }

    const porTipo = new Map(
      atleta.documentos.map(d => [
        String(d.tipo || "").trim().toUpperCase(), d
      ])
    );

    if (!atleta2CadastroPosterior) {
      for (const tipo of obrigatorios) {
        const doc = porTipo.get(tipo);
        if (!doc || !String(doc.arquivoBase64 || "").trim()) {
          return resposta({
            sucesso: false,
            mensagem: `Anexe o documento obrigatório ${tipo} do atleta ${atleta.indice}.`
          }, 400);
        }
      }
    }

    for (const doc of atleta.documentos) {
      const tipo = String(doc.tipo || "").trim().toUpperCase();
      const mime = String(doc.mimeType || "").trim().toLowerCase();
      const base64 = String(doc.arquivoBase64 || "").replace(/\s/g, "");

      if (!obrigatorios.includes(tipo)) {
        return resposta({
          sucesso: false,
          mensagem: `Documento não solicitado na categoria: ${tipo}.`
        }, 400);
      }

      if (!permitidos.has(mime)) {
        return resposta({
          sucesso: false,
          mensagem: "Formato não permitido. Envie PDF, JPG, PNG ou WEBP."
        }, 400);
      }

      // Rejeita Base64 malformado antes de tentar decodificar.
      if (!base64 || base64.length > 7 * 1024 * 1024 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(base64) ||
          base64.length % 4 === 1) {
        return resposta({
          sucesso: false,
          mensagem: "Arquivo vazio ou inválido. Envie novamente o documento."
        }, 400);
      }

      let bytes;
      try {
        const binario = atob(base64);
        bytes = new Uint8Array(binario.length);
        for (let i = 0; i < binario.length; i++) {
          bytes[i] = binario.charCodeAt(i);
        }
      } catch (_) {
        return resposta({
          sucesso: false,
          mensagem: "Arquivo inválido ou corrompido. Envie novamente o documento."
        }, 400);
      }

      if (!bytes.length || bytes.length > 5 * 1024 * 1024) {
        return resposta({
          sucesso: false,
          mensagem: "Cada documento deve ter no máximo 5 MB."
        }, 400);
      }

      const comecaCom = (assinatura) =>
        assinatura.every((valor, indice) => bytes[indice] === valor);

      let assinaturaValida = false;
      if (mime === "application/pdf") {
        assinaturaValida = comecaCom([0x25, 0x50, 0x44, 0x46, 0x2D]); // %PDF-
      } else if (mime === "image/jpeg") {
        assinaturaValida = comecaCom([0xFF, 0xD8, 0xFF]);
      } else if (mime === "image/png") {
        assinaturaValida = comecaCom([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
      } else if (mime === "image/webp") {
        assinaturaValida =
          bytes.length >= 12 &&
          comecaCom([0x52, 0x49, 0x46, 0x46]) && // RIFF
          bytes[8] === 0x57 && bytes[9] === 0x45 &&
          bytes[10] === 0x42 && bytes[11] === 0x50; // WEBP
      }

      if (!assinaturaValida) {
        return resposta({
          sucesso: false,
          mensagem: "O conteúdo do arquivo não corresponde ao formato informado."
        }, 400);
      }
    }
  }

  for (const atleta of atletas) {
    const duplicado = await env.DB.prepare(`
      SELECT id FROM registrations
      WHERE event_id=?
        AND (
          cpf_normalized=? OR
          REPLACE(REPLACE(REPLACE(cpf,'.',''),'-',''),' ','')=?
        )
      LIMIT 1
    `).bind(evento, atleta.cpf, atleta.cpf).first();

    if (duplicado) {
      return resposta({
        sucesso: false,
        mensagem: `O CPF do atleta ${atleta.indice} já possui inscrição neste evento.`
      }, 409);
    }
  }

  if (categoriaDupla) {
    const pairId = `PAIR-${crypto.randomUUID().toUpperCase()}`;
    body.__pairId = pairId;
  }

  const pairId = categoriaDupla ? body.__pairId : null;
  const idsCriados = [];

  try {
    // Reserva uma placa-base para a dupla ou uma placa para o atleta individual.
    const placaAlocada = await env.DB.prepare(`
      UPDATE events
      SET last_plate_number = last_plate_number + 1
      WHERE id = ?
      RETURNING last_plate_number
    `).bind(evento).first();

    if (!placaAlocada) {
      throw new Error("Não foi possível reservar o número da placa.");
    }

    const numeroPlacaBase = Number(placaAlocada.last_plate_number);

    // Reserva atomicamente o próximo número global. A tabela é criada e
    // inicializada pela migration de registration_sequences.
    const sequencia = await env.DB.prepare(`
      UPDATE registration_sequences
      SET last_number = last_number + 1
      WHERE id = 'global'
      RETURNING last_number
    `).first();

    if (!sequencia) {
      throw new Error("Sequência global de inscrições não encontrada. Aplique a migration de registration_sequences antes de habilitar novos cadastros.");
    }

    const numeroBase = Number(sequencia.last_number);
    if (!Number.isSafeInteger(numeroBase) || numeroBase < 1) {
      throw new Error("A sequência global retornou um número de inscrição inválido.");
    }
    const pagamento = cortesia ? "PAGO" : "PENDENTE";
    const status = cortesia ? "CONFIRMADO" : "PENDENTE";
    const observacao = cortesia
      ? (observacaoOriginal
          ? `Cortesia | ${observacaoOriginal}`
          : "Cortesia")
      : observacaoOriginal;

    const registros = [];
    const statementsInscricao = [];
    const dadosAtletas = [];

    // Prepara todos os atletas antes de gravar qualquer um. O DB.batch do D1
    // executa o lote em transação: se uma vaga não comportar a dupla inteira,
    // nenhum dos dois registros fica persistido.
    for (const atleta of atletas) {
      const sufixo = categoriaDupla ? `-${atleta.indice}` : "";
      const numeroInscricao = `${numeroBase}${sufixo}`;
      const numeroPlaca = categoriaDupla
        ? `${numeroPlacaBase}-${atleta.indice}`
        : String(numeroPlacaBase);
      const id = `REG-${crypto.randomUUID().toUpperCase()}`;
      const codigoAcesso = isPublic ? bytesParaHex(crypto.getRandomValues(new Uint8Array(32))) : "";
      const codigoAcessoHash = codigoAcesso ? await gerarHashToken(codigoAcesso) : null;

      // O valor integral fica apenas no primeiro atleta para não duplicar
      // a arrecadação nas consultas financeiras existentes.
      const valorAtleta = atleta.indice === 1 ? valorCentavos : 0;
      const cadastroCompleto = !categoriaDupla || atleta.indice === 1 || !isPublic;

      statementsInscricao.push(env.DB.prepare(`
        INSERT INTO registrations (
          id,registration_number,plate_number,event_id,category_id,batch_id,
          name,cpf,cpf_normalized,email,phone,birth_date,state,city,pcd,team,
          category_name,payment_status,registration_status,amount_cents,is_courtesy,
          notes,created_by,pair_id,sex,access_token_hash
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).bind(
        id,
        numeroInscricao,
        numeroPlaca,
        evento,
        categoria.id,
        loteAplicado?.id || null,
        atleta.nome,
        atleta.cpfOriginal,
        atleta.cpf,
        cadastroCompleto ? atleta.email : null,
        cadastroCompleto ? atleta.telefone : null,
        cadastroCompleto ? (atleta.dataNascimento || null) : null,
        cadastroCompleto ? (atleta.estado || null) : null,
        cadastroCompleto ? (atleta.cidade || null) : null,
        cadastroCompleto ? (atleta.pcd || "NAO") : null,
        cadastroCompleto ? (atleta.equipe || null) : null,
        categoria.name,
        pagamento,
        cadastroCompleto ? status : "PENDENTE",
        valorAtleta,
        cortesia ? 1 : 0,
        observacao,
        admin?.email || "SITE_PUBLICO",
        pairId,
        atleta.sexo || null,
        codigoAcessoHash
      ));

      dadosAtletas.push({
        atleta, id, numeroInscricao, numeroPlaca, codigoAcesso,
        valorAtleta
      });
    }

    // Só considera os IDs criados depois que o lote inteiro foi confirmado.
    await env.DB.batch(statementsInscricao);
    idsCriados.push(...dadosAtletas.map(item => item.id));

    for (const item of dadosAtletas) {
      const { atleta, id, numeroInscricao, numeroPlaca, codigoAcesso, valorAtleta } = item;

      // O aceite de ciência é individual: no cadastro inicial da dupla, somente o Atleta 1 confirma.
      if (isPublic && atleta.indice === 1) {
        await env.DB.prepare(`
          INSERT OR IGNORE INTO registration_privacy_acknowledgements
            (id,registration_id,event_id,policy_version,source)
          VALUES (?,?,?,?,?)
        `).bind(`PRIV-${crypto.randomUUID().toUpperCase()}`,id,evento,PRIVACY_POLICY_VERSION,"INSCRICAO_INICIAL").run();
      }

      const arquivos = [];

      // Os documentos do Atleta 2 serão recebidos somente na conclusão do cadastro.
      if (isPublic && categoriaDupla && atleta.indice === 2) {
        registros.push({
          id,numeroInscricao,numeroPlaca,nome:atleta.nome,cpf:atleta.cpfOriginal,
          email:"",telefone:"",sexo:"",valor:0,arquivos:[],codigoAcesso
        });
        continue;
      }

      for (const doc of atleta.documentos) {
        const salvo = await uploadDocumentoInscricaoDrive(
          env,
          {
            ...doc,
            evento,
            nomeAtleta: atleta.nome,
            cpf: atleta.cpf
          },
          numeroInscricao
        );

        const documentId = `RDOC-${crypto.randomUUID().toUpperCase()}`;
        await env.DB.prepare(`
          INSERT INTO registration_documents (
            id,registration_id,file_name,object_key,content_type
          ) VALUES (?,?,?,?,?)
        `).bind(
          documentId,
          id,
          `${String(doc.tipo).toUpperCase()} - ${String(doc.nome || "documento")}`,
          `drive:${salvo.fileId}`,
          String(doc.mimeType || "application/octet-stream")
        ).run();
        await registrarDocumentoNaFila(env, documentId, evento, id, doc.tipo);

        arquivos.push({
          nome: salvo.nome || doc.nome,
          fileId: salvo.fileId,
          mimeType: salvo.mimeType || doc.mimeType,
          viaWorker: true,
          tipo: doc.tipo
        });
      }

      registros.push({
        id,
        numeroInscricao,
        numeroPlaca,
        nome: atleta.nome,
        cpf: atleta.cpfOriginal,
        email: atleta.email,
        telefone: atleta.telefone,
        sexo: atleta.sexo,
        valor: valorAtleta / 100,
        arquivos,
        codigoAcesso
      });
    }

    let checkout = null;
    let erroCheckout = "";

    if (!cortesia && !categoriaDupla) {
      try {
        checkout = await criarCheckoutInfinitePayWorker(env, {
          id: registros[0].id,
          ref: registros[0].id,
          numero: numeroBase,
          evento,
          nome: atletas[0].nome,
          email: atletas[0].email,
          telefone: atletas[0].telefone,
          valor: valorCentavos / 100,
          validUntil: validadeCheckoutEvento(eventoExiste.registration_end_date),
          categoria: categoria.name
        });

        if (categoriaDupla) {
          await env.DB.prepare(`
            UPDATE registrations
            SET order_nsu=?,checkout_url=?,updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND event_id=?
          `).bind(
            checkout.order_nsu,
            checkout.url,
            registros[0].id,
            evento
          ).run();
        } else {
          await env.DB.prepare(`
            UPDATE registrations
            SET order_nsu=?,checkout_url=?,updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND event_id=?
          `).bind(
            checkout.order_nsu,
            checkout.url,
            registros[0].id,
            evento
          ).run();
        }
      } catch (e) {
        erroCheckout = e?.message ||
          "Não foi possível gerar o checkout InfinitePay.";
        console.error("FALHA AO GERAR CHECKOUT:", erroCheckout);
      }
    }

    return resposta({
      sucesso: true,
      dados: {
        criado: true,
        dupla: categoriaDupla,
        pairId: isPublic ? undefined : pairId,
        id: isPublic ? undefined : registros[0].id,
        ids: isPublic ? undefined : registros.map(a => a.id),
        numeroInscricao: registros[0].numeroInscricao,
        numeroPlaca: registros[0].numeroPlaca,
        atletas: isPublic
          ? registros.map((atleta,index) => ({
              nome: atleta.nome,
              numeroInscricao: atleta.numeroInscricao,
              numeroPlaca: atleta.numeroPlaca,
              ...(categoriaDupla && index === 0 ? { cpf: atleta.cpf } : {}),
              codigoAcesso: atleta.codigoAcesso
            }))
          : registros,
        categoria: categoria.name,
        categoriaLocal,
        lote: loteAplicado,
        pagamento,
        statusInscricao: status,
        valor: valorCentavos / 100,
        evento,
        checkoutUrl: checkout?.url || "",
        orderNsu: checkout?.order_nsu || "",
        avisoCheckout: erroCheckout
      }
    });

  } catch (error) {
    for (const id of idsCriados) {
      try {
        await env.DB.prepare(
          "DELETE FROM registration_documents WHERE registration_id=?"
        ).bind(id).run();

        await env.DB.prepare(
          "DELETE FROM registrations WHERE id=? AND event_id=?"
        ).bind(id, evento).run();
      } catch (_) {}
    }

    console.error(
      "ERRO AO CADASTRAR INSCRIÇÃO D1:",
      error?.message || String(error)
    );

    const mensagemErro = error?.message || String(error);
    if (/LIMITE_EVENTO_ATINGIDO/.test(mensagemErro)) return resposta({ sucesso: false, mensagem: "O limite geral de inscrições deste evento foi atingido. Não há mais vagas disponíveis." }, 409);
    if (/LIMITE_CATEGORIA_ATINGIDO/.test(mensagemErro)) return resposta({ sucesso: false, mensagem: "O limite de vagas desta categoria foi atingido. Escolha outra categoria disponível." }, 409);
    if (/UNIQUE constraint failed:\s*registrations\.event_id\s*,\s*registrations\.cpf_normalized/i.test(mensagemErro)) {
      return resposta({
        sucesso: false,
        mensagem: "Um dos CPFs informados já possui inscrição neste evento."
      }, 409);
    }

    return resposta({
      sucesso: false,
      mensagem: mensagemErro || "Não foi possível cadastrar a inscrição."
    }, 500);
  }
}


async function criarCheckoutInfinitePayWorker(env, dados) {
  const handle = env.INFINITEPAY_HANDLE || "itaitingamtbrace";
  const apiKey = String(env.INFINITEPAY_API_KEY || "").trim();
  if (dados.validUntil && !apiKey) {
    throw new Error("Configure a API Key da InfinitePay no segredo INFINITEPAY_API_KEY do Worker para que o link expire no encerramento das inscrições.");
  }
  const numeroBase = String(dados.numero).split("-")[0];
  const orderNsu = `${dados.evento}-${String(numeroBase).padStart(6, "0")}${dados.orderSuffix ? "-" + String(dados.orderSuffix).replace(/[^A-Z0-9-]/gi,"").toUpperCase() : ""}`;
  const isTrail = dados.evento.startsWith("TRAIL");
  const nomeEvento = isTrail ? "Itaitinga Trail Run" : "Itaitinga MTB Race";
  const redirectBase = isTrail
    ? (env.TRAIL_PAYMENT_URL || "https://itaitingatrailrun.pages.dev/pagamento.html")
    : (env.MTB_PAYMENT_URL || "https://itaitinga-mtb-inscricoes.pages.dev/pagamento.html");
  // A InfinitePay utiliza o objeto customer para pré-preencher os dados
  // do pagador na tela de checkout. Telefone é opcional: só enviamos quando
  // for possível normalizá-lo com segurança para o padrão internacional.
  const customer = {};
  const nomeCliente = String(dados.nome || "").trim();
  const emailCliente = String(dados.email || "").trim();
  const telefoneOriginal = String(dados.telefone || "").trim();
  const telefoneDigits = telefoneOriginal.replace(/\D/g, "");

  if (nomeCliente) customer.name = nomeCliente;
  if (emailCliente) customer.email = emailCliente;

  let telefoneCheckout = "";
  if (telefoneDigits.length === 10 || telefoneDigits.length === 11) {
    telefoneCheckout = `+55${telefoneDigits}`;
  } else if ((telefoneDigits.length === 12 || telefoneDigits.length === 13) && telefoneDigits.startsWith("55")) {
    telefoneCheckout = `+${telefoneDigits}`;
  } else if (telefoneOriginal.startsWith("+") && telefoneDigits.length >= 10 && telefoneDigits.length <= 15) {
    telefoneCheckout = `+${telefoneDigits}`;
  }
  if (telefoneCheckout) customer.phone_number = telefoneCheckout;

  const payload = {
    handle,
    order_nsu: orderNsu,
    items: [{ quantity: 1, price: Math.round(Number(dados.valor) * 100), description: `Inscrição ${nomeEvento} - ${dados.evento}` }],
    ...(Object.keys(customer).length ? { customer } : {}),
    ...(dados.validUntil ? { options: { valid_until: dados.validUntil, single_payment: true } } : {}),
    webhook_url: `${new URL(env.WORKER_PUBLIC_URL || "https://itaitinga-mtb-api.itaitingamtbrace.workers.dev").origin}/webhooks/infinitepay`,
    redirect_url: `${redirectBase}?inscricao=${encodeURIComponent(dados.numero)}&ref=${encodeURIComponent(dados.ref || "")}`
  };
  // Diagnóstico temporário: registra somente estrutura e metadados do payload.
  // Não registrar API Key, CPF, nome, e-mail ou telefone do pagador.
  const urlInfo = (value) => {
    try {
      const u = new URL(value);
      return { protocol: u.protocol, host: u.host, pathname: u.pathname, hasQuery: Boolean(u.search) };
    } catch (_) {
      return { valid: false };
    }
  };
  console.error("DIAGNOSTICO CHECKOUT INFINITEPAY", JSON.stringify({
    handleConfigurado: Boolean(handle),
    apiKeyConfigurada: Boolean(apiKey),
    handleEApiKeyJuntos: Boolean(handle && apiKey),
    order_nsu: orderNsu,
    items: payload.items.map(item => ({
      quantity: item.quantity,
      price: item.price,
      description: item.description,
      priceInteiroPositivo: Number.isSafeInteger(item.price) && item.price >= 100
    })),
    customer: payload.customer ? {
      enviado: true,
      namePresente: Boolean(payload.customer.name),
      nameLength: payload.customer.name?.length || 0,
      emailPresente: Boolean(payload.customer.email),
      emailFormatoBasicoValido: !payload.customer.email || /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(payload.customer.email),
      phonePresente: Boolean(payload.customer.phone_number),
      phoneLength: payload.customer.phone_number?.length || 0,
      phoneFormatoInternacional: !payload.customer.phone_number || /^\\+[1-9]\d{7,14}$/.test(payload.customer.phone_number)
    } : { enviado: false },
    options: payload.options || null,
    webhook: urlInfo(payload.webhook_url),
    redirect: urlInfo(payload.redirect_url)
  }));
  const resp = await fetch("https://api.checkout.infinitepay.io/links", {
    method:"POST",
    headers:{"Content-Type":"application/json", ...(apiKey ? {"X-Api-Key":apiKey} : {})},
    body:JSON.stringify(payload)
  });
  const raw = await resp.text();
  let result; try { result = JSON.parse(raw); } catch (_) { throw new Error("Resposta inválida da InfinitePay."); }
  if (!resp.ok || !result.url) {
    const detalhe = String(result.message || result.error || raw || "Resposta sem URL de checkout.").slice(0, 500);
    throw new Error(`InfinitePay não gerou o checkout (HTTP ${resp.status}): ${detalhe}`);
  }
  return {url:result.url, order_nsu:result.order_nsu || orderNsu};
}


async function escolherPagamentoDuplaPublico(request, env) {
  try {
    await garantirColunaCodigoAcesso(env);
    const body=await request.json().catch(()=>({}));
    const evento=String(body.evento||"").trim().toUpperCase();
    const cpf=String(body.cpf||"").replace(/\D/g,"");
    const codigoAcesso=String(body.codigoAcesso||"").trim();
    const opcao=String(body.opcao||"").trim().toUpperCase();
    if(!evento||evento.length>100||!/^\d{11}$/.test(cpf)||!validarCpfWorker(cpf)||!codigoAcesso||!["INTEGRAL","PARTE"].includes(opcao))
      return resposta({sucesso:false,mensagem:"Informe a opção de pagamento da dupla."},400);
    const eventoPeriodo=await env.DB.prepare("SELECT id,start_date,registration_end_date FROM events WHERE id=? AND active=1 LIMIT 1").bind(evento).first();
    if(!eventoPeriodo)return resposta({sucesso:false,mensagem:"Evento não encontrado ou inativo."},404);
    const periodo=obterPeriodoInscricoes(eventoPeriodo);
    if(!periodo.aberto)return resposta({sucesso:false,mensagem:periodo.aguardandoAbertura?"As inscrições ainda não foram abertas.":"O período de inscrições foi encerrado. Não é possível iniciar um pagamento."},403);
    const atleta1=await env.DB.prepare("SELECT id,registration_number,event_id,name,email,phone,category_id,amount_cents,payment_status,checkout_url,order_nsu,pair_id,access_token_hash FROM registrations WHERE event_id=? AND cpf_normalized=? LIMIT 1").bind(evento,cpf).first();
    if(!atleta1||!(await validarCodigoAcessoRegistro(atleta1,codigoAcesso))||!atleta1.pair_id||!String(atleta1.registration_number||"").endsWith("-1"))
      return resposta({sucesso:false,mensagem:"Não foi localizada a inscrição do Atleta 1 desta dupla."},404);
    if(await verificarVagasEsgotadas(env,evento,atleta1.category_id)) return resposta({sucesso:false,mensagem:"As vagas deste evento ou categoria foram preenchidas. O pagamento não está mais disponível."},403);
    const grupo=await env.DB.prepare("SELECT id,registration_number,event_id,name,email,phone,amount_cents,payment_status,checkout_url,order_nsu,pair_id FROM registrations WHERE event_id=? AND pair_id=? ORDER BY registration_number").bind(evento,atleta1.pair_id).all();
    const atletas=grupo.results||[];
    const atleta2=atletas.find(x=>String(x.registration_number||"").endsWith("-2"));
    if(atletas.length!==2||!atleta2)return resposta({sucesso:false,mensagem:"A dupla não possui os dois atletas cadastrados corretamente."},409);
    if(atletas.some(x=>String(x.payment_status||"").toUpperCase()==="PAGO"))
      return resposta({sucesso:false,mensagem:"Um pagamento desta dupla já foi confirmado. Não é possível alterar a opção."},409);
    const totalCentavos=atletas.reduce((s,x)=>s+Number(x.amount_cents||0),0);
    if(!Number.isFinite(totalCentavos)||totalCentavos<=0)return resposta({sucesso:false,mensagem:"Não foi possível identificar o valor total da dupla."},409);
    if(opcao==="PARTE"&&totalCentavos<2)return resposta({sucesso:false,mensagem:"O valor da inscrição não permite dividir o pagamento em duas partes."},400);
    const modoAtual=Number(atleta2.amount_cents||0)>0?"PARTE":"INTEGRAL";
    const nsuAtual=String(atleta1.order_nsu||"");
    const selecaoNova=/(?:DUPLA|A1)$/.test(nsuAtual);
    if(selecaoNova&&modoAtual!==opcao)
      return resposta({sucesso:false,mensagem:"A opção de pagamento desta dupla já foi selecionada. Consulte a inscrição para continuar."},409);
    if(atleta1.checkout_url&&nsuAtual&&modoAtual===opcao)
      return resposta({sucesso:true,dados:{checkoutUrl:atleta1.checkout_url,orderNsu:nsuAtual,valor:Number(atleta1.amount_cents||0)/100,reutilizado:true}});
    const valorA1=opcao==="INTEGRAL"?totalCentavos:Math.floor(totalCentavos/2);
    const valorA2=opcao==="INTEGRAL"?0:totalCentavos-valorA1;
    // Atualiza os valores dos dois atletas em uma única operação atômica no D1.
    // Se qualquer uma das instruções falhar, o lote inteiro é revertido.
    await env.DB.batch([
      env.DB.prepare("UPDATE registrations SET amount_cents=?,checkout_url=NULL,order_nsu=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=?")
        .bind(valorA1,atleta1.id,evento),
      env.DB.prepare("UPDATE registrations SET amount_cents=?,checkout_url=NULL,order_nsu=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=?")
        .bind(valorA2,atleta2.id,evento)
    ]);
    const checkout=await criarCheckoutInfinitePayWorker(env,{
      numero:String(atleta1.registration_number).split("-")[0],
      ref:atleta1.id,
      orderSuffix:opcao==="INTEGRAL"?"DUPLA":"A1",
      evento,
      nome:atleta1.name,
      email:atleta1.email,
      telefone:atleta1.phone,
      valor:valorA1/100,
      validUntil:validadeCheckoutEvento(eventoPeriodo.registration_end_date)
    });
    await env.DB.prepare("UPDATE registrations SET order_nsu=?,checkout_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=?").bind(checkout.order_nsu,checkout.url,atleta1.id,evento).run();
    return resposta({sucesso:true,dados:{checkoutUrl:checkout.url,orderNsu:checkout.order_nsu,valor:valorA1/100,valorAtleta2:valorA2/100,opcao}});
  }catch(e){
    console.error("ERRO AO DEFINIR PAGAMENTO DA DUPLA:",e?.message||String(e));
    return resposta({sucesso:false,mensagem:e?.message||"Não foi possível gerar o pagamento da dupla."},502);
  }
}


async function concederDescontoInscricao(request, env) {
  const body = await request.json().catch(() => ({}));
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);

  const evento = String(body.evento || "").trim().toUpperCase();
  const identificador = String(body.id || "").trim();
  const tipo = String(body.tipo || "").trim().toUpperCase();
  const valorInformado = Number(String(body.valor ?? "").trim().replace(",", "."));
  const motivo = String(body.motivo || "").trim();

  if (!evento || !identificador) return resposta({sucesso:false,mensagem:"Evento ou inscrição inválidos."},400);
  if (!["VALOR","PERCENTUAL"].includes(tipo)) return resposta({sucesso:false,mensagem:"Selecione desconto por valor ou percentual."},400);
  if (!Number.isFinite(valorInformado) || valorInformado <= 0) return resposta({sucesso:false,mensagem:"Informe um desconto maior que zero."},400);
  if (tipo === "PERCENTUAL" && valorInformado >= 100) return resposta({sucesso:false,mensagem:"O percentual deve ser menor que 100%. Para zerar a inscrição, utilize a opção de cortesia."},400);
  if (motivo.length < 3 || motivo.length > 1000) return resposta({sucesso:false,mensagem:"Informe o motivo do desconto (de 3 a 1.000 caracteres)."},400);
  if (!(await acessoEventoPermitido(admin, evento, env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento."},403);

  const item = await env.DB.prepare(
    "SELECT id,registration_number,event_id,name,email,phone,amount_cents,payment_status,registration_status,checkout_url,order_nsu,pair_id,is_courtesy FROM registrations WHERE event_id=? AND (id=? OR registration_number=?) LIMIT 1"
  ).bind(evento, identificador, identificador).first();
  if (!item) return resposta({sucesso:false,mensagem:"Inscrição não encontrada."},404);

  let membros = [item];
  if (item.pair_id) {
    const grupo = await env.DB.prepare(
      "SELECT id,registration_number,event_id,name,email,phone,amount_cents,payment_status,registration_status,checkout_url,order_nsu,pair_id,is_courtesy FROM registrations WHERE event_id=? AND pair_id=? ORDER BY registration_number"
    ).bind(evento, item.pair_id).all();
    membros = grupo.results || [];
    if (membros.length !== 2) return resposta({sucesso:false,mensagem:"Não foi possível localizar os dois atletas da dupla."},409);
  }

  if (membros.some(x => String(x.payment_status || "").toUpperCase() === "PAGO")) {
    return resposta({sucesso:false,mensagem:"Não é possível conceder desconto depois que o pagamento já foi confirmado."},409);
  }
  if (membros.some(x => Number(x.is_courtesy || 0) === 1)) {
    return resposta({sucesso:false,mensagem:"Inscrições de cortesia não recebem desconto."},409);
  }
  if (membros.some(x => String(x.registration_status || "").toUpperCase() === "CANCELADO")) {
    return resposta({sucesso:false,mensagem:"Não é possível conceder desconto em uma inscrição cancelada."},409);
  }

  const valorAntes = membros.reduce((s,x) => s + Math.max(0,Number(x.amount_cents || 0)),0);
  if (!Number.isSafeInteger(valorAntes) || valorAntes <= 0) return resposta({sucesso:false,mensagem:"Esta inscrição não possui valor pendente para aplicar desconto."},409);
  const descontoCentavos = tipo === "PERCENTUAL"
    ? Math.round(valorAntes * valorInformado / 100)
    : Math.round(valorInformado * 100);
  if (!Number.isSafeInteger(descontoCentavos) || descontoCentavos <= 0 || descontoCentavos >= valorAntes) {
    return resposta({sucesso:false,mensagem:"O desconto precisa ser maior que zero e menor que o valor total da inscrição."},400);
  }

  const valoresNovos = membros.map(x => Math.max(0,Number(x.amount_cents || 0)));
  const reducoes = valoresNovos.map(v => v > 0 ? Math.floor(descontoCentavos * v / valorAntes) : 0);
  let restante = descontoCentavos - reducoes.reduce((s,v)=>s+v,0);
  for (let i=0; i<valoresNovos.length && restante>0; i++) {
    const adicionar = Math.min(valoresNovos[i] - reducoes[i], restante);
    reducoes[i] += adicionar;
    restante -= adicionar;
  }
  if (restante !== 0) return resposta({sucesso:false,mensagem:"Não foi possível distribuir o desconto entre os atletas."},409);
  const valoresFinais = valoresNovos.map((v,i)=>v-reducoes[i]);
  if (valoresFinais.reduce((s,v)=>s+v,0) <= 0) return resposta({sucesso:false,mensagem:"O desconto precisa manter um valor positivo para pagamento."},400);

  const eventoInfo = await env.DB.prepare("SELECT registration_end_date FROM events WHERE id=? LIMIT 1").bind(evento).first();
  const validUntil = validadeCheckoutEvento(eventoInfo?.registration_end_date);
  const nonce = "DSC" + Date.now().toString(36).toUpperCase() + crypto.randomUUID().replace(/-/g,"").slice(0,6).toUpperCase();
  const novosCheckouts = [];

  try {
    for (let i=0; i<membros.length; i++) {
      if (valoresFinais[i] <= 0) {
        novosCheckouts.push({checkout:null,orderNsu:""});
        continue;
      }
      const atleta = membros[i];
      const sufixoAtleta = item.pair_id ? (String(atleta.registration_number || "").endsWith("-2") ? "-A2" : "-A1") : "";
      const checkout = await criarCheckoutInfinitePayWorker(env, {
        numero: String(atleta.registration_number).split("-")[0],
        ref: atleta.id,
        orderSuffix: nonce + sufixoAtleta,
        evento,
        nome: atleta.name,
        email: atleta.email,
        telefone: atleta.phone,
        valor: valoresFinais[i] / 100,
        validUntil
      });
      novosCheckouts.push({checkout,orderNsu:checkout.order_nsu});
    }
  } catch (erro) {
    console.error("ERRO AO GERAR CHECKOUT COM DESCONTO:", erro?.message || String(erro));
    return resposta({sucesso:false,mensagem:erro?.message || "Não foi possível gerar o novo checkout com desconto."},502);
  }

  const consultaGrupo = item.pair_id ? "pair_id=?" : "id=?";
  const statusAtualizados = await env.DB.prepare(
    "SELECT id,payment_status FROM registrations WHERE event_id=? AND " + consultaGrupo
  ).bind(evento, item.pair_id || item.id).all();
  if ((statusAtualizados.results || []).some(x=>String(x.payment_status || "").toUpperCase()==="PAGO")) {
    return resposta({sucesso:false,mensagem:"O pagamento foi confirmado durante a operação. O desconto não foi aplicado."},409);
  }

  const comandos = [];
  for (let i=0; i<membros.length; i++) {
    comandos.push(env.DB.prepare(
      "UPDATE registrations SET amount_cents=?,order_nsu=?,checkout_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=? AND payment_status<>'PAGO'"
    ).bind(valoresFinais[i],novosCheckouts[i].orderNsu || null,novosCheckouts[i].checkout?.url || null,membros[i].id,evento));
  }

  comandos.push(env.DB.prepare(
    "INSERT INTO registration_discount_history (id,event_id,registration_id,pair_id,admin_id,admin_name,discount_type,input_value,reason,amount_before_cents,discount_cents,amount_after_cents,previous_order_nsu,new_order_nsus) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(
    crypto.randomUUID(),evento,item.id,item.pair_id || null,admin.id,admin.name,
    tipo,valorInformado,motivo,valorAntes,descontoCentavos,valorAntes-descontoCentavos,
    membros.map(x=>x.order_nsu || "").filter(Boolean).join(" | "),
    JSON.stringify(novosCheckouts.map(x=>x.orderNsu).filter(Boolean))
  ));

  try {
    await env.DB.batch(comandos);
    const detalheRequest = new Request(request.url, {
      method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({token:body.token,evento,id:item.registration_number})
    });
    return await obterDetalheInscricao(detalheRequest,env);
  } catch (erro) {
    console.error("ERRO AO REGISTRAR DESCONTO:",erro?.message || String(erro));
    return resposta({sucesso:false,mensagem:"Não foi possível registrar o desconto. Atualize a inscrição antes de tentar novamente."},500);
  }
}


async function gerarCheckoutInscricao(request, env) {
  const body = await request.json();
  const admin = await validarSessao(body.token, env);

  if (!admin) {
    return resposta({
      sucesso: false,
      mensagem: "Sessão inválida ou expirada."
    }, 401);
  }

  const evento = String(body.evento || "").trim().toUpperCase();
  const eventoPeriodo = await env.DB.prepare("SELECT start_date, registration_end_date FROM events WHERE id=? LIMIT 1").bind(evento).first();
  const periodo = obterPeriodoInscricoes(eventoPeriodo);
  if (!periodo.aberto) return resposta({ sucesso: false, mensagem: periodo.aguardandoAbertura ? "As inscrições ainda não foram abertas." : "O período de inscrições foi encerrado. Não é possível gerar um novo checkout." }, 403);
  const identificador = String(body.id || "").trim();

  const item = await env.DB.prepare(`
    SELECT id,registration_number,event_id,name,email,phone,
           amount_cents,payment_status,registration_status,checkout_url,order_nsu,pair_id
    FROM registrations
    WHERE event_id=? AND (id=? OR registration_number=?)
    LIMIT 1
  `).bind(evento, identificador, identificador).first();

  if (!item) {
    return resposta({
      sucesso: false,
      mensagem: "Inscrição não encontrada."
    }, 404);
  }

  let principal = item;
  let membros = [item];

  if (item.pair_id) {
    const grupo = await env.DB.prepare(`
      SELECT id,registration_number,event_id,name,email,phone,
             amount_cents,payment_status,registration_status,checkout_url,order_nsu,pair_id
      FROM registrations
      WHERE event_id=? AND pair_id=?
      ORDER BY registration_number
    `).bind(evento, item.pair_id).all();

    membros = grupo.results || [];

    if (membros.length !== 2) {
      return resposta({
        sucesso: false,
        mensagem: "A dupla não possui os dois atletas cadastrados corretamente."
      }, 409);
    }

    principal = membros.find(a => String(a.id)===String(item.id) && Number(a.amount_cents||0)>0 && String(a.payment_status||"").toUpperCase()!=="PAGO")
      || membros.find(a => Number(a.amount_cents || 0) > 0 && String(a.payment_status||"").toUpperCase()!=="PAGO")
      || membros.find(a => String(a.id)===String(item.id) && Number(a.amount_cents||0)>0)
      || membros.find(a => Number(a.amount_cents || 0) > 0);

    if (!principal) {
      return resposta({
        sucesso: false,
        mensagem: "Não foi localizado o valor do pagamento da dupla."
      }, 409);
    }
  }

  if (membros.every(a =>
    String(a.payment_status || "").toUpperCase() === "PAGO"
  )) {
    return resposta({
      sucesso: false,
      mensagem: "Esta inscrição já está paga."
    }, 400);
  }

  const checkoutExistente = principal.checkout_url || "";
  const orderExistente = principal.order_nsu || "";
  const substituirExistente = body.substituirExistente === true;

  if (String(principal.payment_status || "").toUpperCase() === "PAGO") {
    return resposta({ sucesso: false, mensagem: "O pagamento deste checkout já foi confirmado. Não é possível substituí-lo." }, 409);
  }
  if (String(principal.registration_status || "").toUpperCase() === "CANCELADO") {
    return resposta({ sucesso: false, mensagem: "Não é possível gerar checkout para uma inscrição cancelada." }, 409);
  }

  if (checkoutExistente && !substituirExistente) {
    return resposta({
      sucesso: true,
      dados: {
        checkoutUrl: checkoutExistente,
        orderNsu: orderExistente,
        reutilizado: true
      }
    });
  }

  if (Number(principal.amount_cents || 0) <= 0) {
    return resposta({
      sucesso: false,
      mensagem: "Inscrição de cortesia ou sem valor não gera checkout."
    }, 400);
  }

  try {
    const checkout = await criarCheckoutInfinitePayWorker(env, {
      numero: String(principal.registration_number).split("-")[0],
      ref: principal.id,
      orderSuffix: substituirExistente
        ? ("ADM" + Date.now().toString(36).toUpperCase() + crypto.randomUUID().replace(/-/g,"").slice(0,6).toUpperCase() + (item.pair_id ? (String(principal.registration_number||"").endsWith("-2") ? "A2" : "A1") : ""))
        : (item.pair_id && Number(membros.find(a=>String(a.registration_number||"").endsWith("-2"))?.amount_cents||0)>0
          ? (String(principal.registration_number||"").endsWith("-2")?"A2":"A1")
          : (item.pair_id?"DUPLA":"")),
      evento,
      nome: principal.name,
      email: principal.email,
      telefone: principal.phone,
      valor: Number(principal.amount_cents) / 100,
      validUntil: validadeCheckoutEvento(eventoPeriodo.registration_end_date)
    });

    if (item.pair_id) {
      await env.DB.prepare(`
        UPDATE registrations
        SET order_nsu=?,checkout_url=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND event_id=?
      `).bind(
        checkout.order_nsu,
        checkout.url,
        principal.id,
        evento
      ).run();
    } else {
      await env.DB.prepare(`
        UPDATE registrations
        SET order_nsu=?,checkout_url=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND event_id=?
      `).bind(
        checkout.order_nsu,
        checkout.url,
        principal.id,
        evento
      ).run();
    }

    return resposta({
      sucesso: true,
      dados: {
        checkoutUrl: checkout.url,
        orderNsu: checkout.order_nsu
      }
    });

  } catch (e) {
    return resposta({
      sucesso: false,
      mensagem: e?.message || "Falha ao gerar checkout."
    }, 502);
  }
}



async function processarRetornoPagamentoPublico(request, env) {
  try {
    const body = await request.json().catch(() => ({}));
    const evento = String(body.evento || "").trim().toUpperCase();
    const ref = String(body.ref || "").trim();
    const orderNsu = String(body.order_nsu || "").trim();
    const transactionNsu = String(body.transaction_nsu || "").trim();
    const invoiceSlug = String(body.invoice_slug || body.slug || "").trim();
    const receiptUrl = String(body.receipt_url || "").trim();
    if (!evento || !ref || !orderNsu || !transactionNsu || !invoiceSlug) {
      return resposta({ sucesso: false, mensagem: "Dados de retorno do pagamento incompletos." }, 400);
    }

    const item = await env.DB.prepare(
      "SELECT * FROM registrations WHERE id=? AND event_id=? AND order_nsu=? LIMIT 1"
    ).bind(ref, evento, orderNsu).first();
    if (!item) {
      await garantirTabelaTrocasCategoria(env);
      const troca = await env.DB.prepare("SELECT * FROM registration_category_changes WHERE registration_id=? AND event_id=? AND order_nsu=? LIMIT 1").bind(ref,evento,orderNsu).first();
      if (!troca) return resposta({ sucesso: false, mensagem: "Checkout não corresponde à inscrição informada." }, 404);
      return await processarPagamentoComplementoTroca(env,troca,transactionNsu,invoiceSlug,body.capture_method,receiptUrl);
    }

    const handle = env.INFINITEPAY_HANDLE || "itaitingamtbrace";
    const confirmacao = await fetch("https://api.checkout.infinitepay.io/payment_check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle, order_nsu: orderNsu, transaction_nsu: transactionNsu, slug: invoiceSlug })
    });
    const raw = await confirmacao.text();
    let verificacao;
    try { verificacao = JSON.parse(raw); }
    catch (_) { return resposta({ sucesso: false, mensagem: "A InfinitePay retornou uma resposta inválida." }, 502); }
    if (!confirmacao.ok) return resposta({ sucesso: false, mensagem: "Não foi possível confirmar o pagamento na InfinitePay." }, 502);
    if (verificacao.success !== true || verificacao.paid !== true) {
      return resposta({ sucesso: false, mensagem: "A InfinitePay ainda não confirmou este pagamento." }, 400);
    }
    if (Number(verificacao.amount) !== Number(item.amount_cents)) {
      return resposta({ sucesso: false, mensagem: "O valor confirmado não corresponde ao valor da inscrição." }, 400);
    }
    if (String(item.payment_status || "").toUpperCase() === "PAGO" && String(item.transaction_nsu || "") !== transactionNsu) {
      return resposta({ sucesso: false, mensagem: "Esta inscrição já foi confirmada com outra transação." }, 409);
    }

    const metodoRaw = String(verificacao.capture_method || body.capture_method || "").toLowerCase();
    const metodo = metodoRaw === "credit_card" ? "Cartão de crédito" : metodoRaw === "pix" ? "PIX" : metodoRaw;
    await env.DB.prepare(`
      UPDATE registrations
      SET payment_status='PAGO',
          registration_status=CASE WHEN email IS NOT NULL AND trim(email)<>''
            AND birth_date IS NOT NULL AND sex IS NOT NULL AND phone IS NOT NULL
            AND state IS NOT NULL AND city IS NOT NULL
            THEN 'CONFIRMADO' ELSE 'PENDENTE' END,
          payment_method=?, transaction_nsu=?,
          payment_proof_key=COALESCE(NULLIF(?,''),payment_proof_key),
          payment_date=COALESCE(payment_date,CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND event_id=? AND order_nsu=?
    `).bind(metodo, transactionNsu, receiptUrl, item.id, item.event_id, orderNsu).run();

    if (item.pair_id) {
      const parceiro = await env.DB.prepare(
        "SELECT id,amount_cents FROM registrations WHERE event_id=? AND pair_id=? AND id<>? LIMIT 1"
      ).bind(item.event_id, item.pair_id, item.id).first();
      if (parceiro && Number(parceiro.amount_cents || 0) === 0) {
        await env.DB.prepare(`
          UPDATE registrations
          SET payment_status='PAGO',
              registration_status=CASE WHEN email IS NOT NULL AND trim(email)<>''
                AND birth_date IS NOT NULL AND sex IS NOT NULL AND phone IS NOT NULL
                AND state IS NOT NULL AND city IS NOT NULL
                THEN 'CONFIRMADO' ELSE 'PENDENTE' END,
              updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND event_id=?
        `).bind(parceiro.id, item.event_id).run();
      }
    }
    return resposta({ sucesso: true, dados: { atualizado: true, order_nsu: orderNsu, transaction_nsu: transactionNsu } });
  } catch (erro) {
    console.error("ERRO AO PROCESSAR RETORNO DO PAGAMENTO:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível confirmar o retorno do pagamento." }, 500);
  }
}


async function garantirTabelaTrocasCategoria(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS registration_category_changes (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      registration_id TEXT NOT NULL,
      pair_id TEXT,
      previous_category_id TEXT,
      previous_category_name TEXT NOT NULL,
      new_category_id TEXT NOT NULL,
      new_category_name TEXT NOT NULL,
      amount_before_cents INTEGER NOT NULL DEFAULT 0,
      amount_due_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      checkout_url TEXT,
      order_nsu TEXT UNIQUE,
      transaction_nsu TEXT,
      payment_method TEXT,
      admin_id TEXT,
      admin_name TEXT,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      paid_at TEXT,
      applied_at TEXT
    )
  `).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_registration_category_changes_group ON registration_category_changes(event_id, pair_id, registration_id, created_at)").run();
  await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_registration_category_changes_pending ON registration_category_changes(event_id, COALESCE(pair_id, registration_id)) WHERE status='PENDENTE'").run();
}

async function aplicarTrocaCategoriaConfirmada(env, troca, transactionNsu, metodo, receiptUrl = "") {
  if (String(troca.status || "").toUpperCase() === "PAGO") {
    if (String(troca.transaction_nsu || "") !== String(transactionNsu || "")) {
      throw new Error("Esta cobrança já foi confirmada com outra transação.");
    }
    return;
  }
  const membros = troca.pair_id
    ? await env.DB.prepare("SELECT id FROM registrations WHERE event_id=? AND pair_id=?").bind(troca.event_id, troca.pair_id).all()
    : await env.DB.prepare("SELECT id FROM registrations WHERE event_id=? AND id=?").bind(troca.event_id, troca.registration_id).all();
  if (!membros.results?.length || (troca.pair_id && membros.results.length !== 2)) {
    throw new Error("Não foi possível localizar todos os atletas para aplicar a troca.");
  }
  const comandos = membros.results.map(m => env.DB.prepare(`
    UPDATE registrations
    SET category_id=?, category_name=?, updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND event_id=?
  `).bind(troca.new_category_id, troca.new_category_name, m.id, troca.event_id));
  comandos.push(env.DB.prepare(`
    UPDATE registration_category_changes
    SET status='PAGO', transaction_nsu=?, payment_method=?,
        paid_at=COALESCE(paid_at,CURRENT_TIMESTAMP), applied_at=CURRENT_TIMESTAMP
    WHERE id=? AND status='PENDENTE'
  `).bind(transactionNsu, metodo || "", troca.id));
  await env.DB.batch(comandos);
}

async function trocarCategoriaInscricaoPaga(request, env) {
  const body = await request.json().catch(() => ({}));
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso:false,mensagem:"Sessão inválida ou expirada." },401);
  const evento=String(body.evento||"").trim().toUpperCase();
  const identificador=String(body.id||"").trim();
  const categoriaId=String(body.categoriaId||"").trim();
  const motivo=String(body.motivo||"").trim();
  if(!evento||!identificador||!categoriaId) return resposta({sucesso:false,mensagem:"Inscrição e nova categoria são obrigatórias."},400);
  if(motivo.length<3||motivo.length>1000) return resposta({sucesso:false,mensagem:"Informe o motivo da troca (de 3 a 1.000 caracteres)."},400);
  if(!(await acessoEventoPermitido(admin,evento,env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento."},403);
  await garantirTabelaTrocasCategoria(env);

  const item=await env.DB.prepare(`
    SELECT id,registration_number,event_id,category_id,category_name,pair_id,
           payment_status,registration_status,is_courtesy,birth_date,sex
    FROM registrations WHERE event_id=? AND (id=? OR registration_number=?) LIMIT 1
  `).bind(evento,identificador,identificador).first();
  if(!item) return resposta({sucesso:false,mensagem:"Inscrição não encontrada."},404);
  const membros=item.pair_id
    ? (await env.DB.prepare(`SELECT id,registration_number,payment_status,registration_status,birth_date,sex FROM registrations WHERE event_id=? AND pair_id=? ORDER BY registration_number`).bind(evento,item.pair_id).all()).results||[]
    : [item];
  if(item.pair_id && membros.length!==2) return resposta({sucesso:false,mensagem:"Não foi possível localizar os dois atletas da dupla."},409);
  if(membros.some(x=>String(x.payment_status||"").toUpperCase()!=="PAGO")) return resposta({sucesso:false,mensagem:"Esta troca está disponível somente para inscrições com pagamento confirmado de todos os atletas."},409);
  if(membros.some(x=>String(x.registration_status||"").toUpperCase()==="CANCELADO")) return resposta({sucesso:false,mensagem:"Não é possível trocar a categoria de uma inscrição cancelada."},409);

  const categoria=await env.DB.prepare("SELECT id,name,min_age,max_age,participation_type,composition,active FROM categories WHERE id=? AND event_id=? LIMIT 1").bind(categoriaId,evento).first();
  if(!categoria||Number(categoria.active)!==1) return resposta({sucesso:false,mensagem:"A nova categoria não existe, está inativa ou pertence a outro evento."},400);
  const ehDupla=Boolean(item.pair_id);
  if(ehDupla!==(String(categoria.participation_type||"INDIVIDUAL").toUpperCase()==="DUPLA")) return resposta({sucesso:false,mensagem:"A nova categoria precisa manter o mesmo tipo de participação: individual ou dupla."},400);
  if(String(item.category_id||"")===categoria.id) return resposta({sucesso:false,mensagem:"Esta inscrição já está nesta categoria."},409);
  const composicao=String(categoria.composition||"LIVRE").toUpperCase();
  if(ehDupla){
    const sexos=membros.map(x=>String(x.sex||"").toUpperCase());
    if(composicao==="MASCULINA"&&!sexos.every(x=>x==="MASCULINO")) return resposta({sucesso:false,mensagem:"A nova categoria exige uma dupla masculina."},400);
    if(composicao==="FEMININA"&&!sexos.every(x=>x==="FEMININO")) return resposta({sucesso:false,mensagem:"A nova categoria exige uma dupla feminina."},400);
    if(composicao==="MISTA"&&!(sexos.includes("MASCULINO")&&sexos.includes("FEMININO"))) return resposta({sucesso:false,mensagem:"A nova categoria exige uma dupla mista."},400);
  } else if(composicao==="MASCULINA"&&String(item.sex||"").toUpperCase()!=="MASCULINO") return resposta({sucesso:false,mensagem:"A categoria selecionada exige atleta do sexo masculino."},400);
  else if(composicao==="FEMININA"&&String(item.sex||"").toUpperCase()!=="FEMININO") return resposta({sucesso:false,mensagem:"A categoria selecionada exige atleta do sexo feminino."},400);

  const eventoInfo=await env.DB.prepare("SELECT event_date FROM events WHERE id=? LIMIT 1").bind(evento).first();
  const dataEvento=String(eventoInfo?.event_date||"").slice(0,10);
  for(const atleta of membros){
    const nascimento=String(atleta.birth_date||"").slice(0,10);
    if(categoria.min_age!=null||categoria.max_age!=null){
      if(!/^\d{4}-\d{2}-\d{2}$/.test(nascimento)||!/^\d{4}-\d{2}-\d{2}$/.test(dataEvento)) return resposta({sucesso:false,mensagem:"Não foi possível validar a idade na data do evento para todos os atletas."},409);
      const idade=calcularIdadeNaData_(nascimento,dataEvento);
      if(idade===null) return resposta({sucesso:false,mensagem:"Não foi possível validar a idade de todos os atletas na data do evento."},409);
      if(categoria.min_age!=null&&idade<Number(categoria.min_age)) return resposta({sucesso:false,mensagem:"Um dos atletas não atende à idade mínima da nova categoria na data do evento."},400);
      if(categoria.max_age!=null&&idade>Number(categoria.max_age)) return resposta({sucesso:false,mensagem:"Um dos atletas ultrapassa a idade máxima da nova categoria na data do evento."},400);
    }
  }

  const id=crypto.randomUUID();
  const valorMantido=membros.reduce((s,x)=>s+Math.max(0,Number(x.amount_cents||0)),0);
  await env.DB.prepare(`
    INSERT INTO registration_category_changes
      (id,event_id,registration_id,pair_id,previous_category_id,previous_category_name,new_category_id,new_category_name,
       amount_before_cents,amount_due_cents,status,checkout_url,order_nsu,admin_id,admin_name,reason,applied_at)
    VALUES (?,?,?,?,?,?,?,?,?,0,'SEM_COMPLEMENTO',NULL,NULL,?,?,?,CURRENT_TIMESTAMP)
  `).bind(id,evento,item.id,item.pair_id||null,item.category_id||null,item.category_name||"",categoria.id,categoria.name,
    valorMantido,admin.id,admin.name,motivo).run();

  const comandos=membros.map(m=>env.DB.prepare(`
    UPDATE registrations SET category_id=?,category_name=?,updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND event_id=?
  `).bind(categoria.id,categoria.name,m.id,evento));
  await env.DB.batch(comandos);

  const detalheRequest=new Request(request.url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:body.token,evento,id:item.registration_number})});
  return await obterDetalheInscricao(detalheRequest,env);
}

async function processarPagamentoComplementoTroca(env, troca, transactionNsu, invoiceSlug, metodoRaw, receiptUrl) {
  const handle=env.INFINITEPAY_HANDLE||"itaitingamtbrace";
  const confirmacao=await fetch("https://api.checkout.infinitepay.io/payment_check",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({handle,order_nsu:troca.order_nsu,transaction_nsu:transactionNsu,slug:invoiceSlug})
  });
  const raw=await confirmacao.text(); let verificacao;
  try{verificacao=JSON.parse(raw);}catch{return resposta({sucesso:false,mensagem:"A InfinitePay retornou uma resposta inválida."},502);}
  if(!confirmacao.ok) return resposta({sucesso:false,mensagem:"Não foi possível confirmar o complemento na InfinitePay."},502);
  if(verificacao.success!==true||verificacao.paid!==true) return resposta({sucesso:false,mensagem:"A InfinitePay ainda não confirmou o pagamento do complemento."},400);
  if(Number(verificacao.amount)!==Number(troca.amount_due_cents)) return resposta({sucesso:false,mensagem:"O valor confirmado não corresponde ao complemento da troca."},400);
  const rawMetodo=String(verificacao.capture_method||metodoRaw||"").toLowerCase();
  const metodo=rawMetodo==="credit_card"?"Cartão de crédito":rawMetodo==="pix"?"PIX":rawMetodo;
  try{await aplicarTrocaCategoriaConfirmada(env,troca,transactionNsu,metodo,receiptUrl);}
  catch(e){return resposta({sucesso:false,mensagem:e.message||"Não foi possível aplicar a categoria após confirmar o pagamento."},409);}
  return resposta({sucesso:true,dados:{atualizado:true,complemento:true,order_nsu:troca.order_nsu,transaction_nsu:transactionNsu}});
}

async function processarWebhookInfinitePayWorker(request, env) {
  const body = await request.json().catch(() => ({}));
  const orderNsu = String(body.order_nsu || "").trim();
  const transactionNsu = String(body.transaction_nsu || "").trim();
  const invoiceSlug = String(body.invoice_slug || "").trim();

  if (!orderNsu || !transactionNsu || !invoiceSlug) return resposta({ sucesso: false, mensagem: "Webhook incompleto." }, 400);
  const item = await env.DB.prepare(`
    SELECT * FROM registrations WHERE order_nsu=? ORDER BY amount_cents DESC LIMIT 1
  `).bind(orderNsu).first();
  if (!item) {
    await garantirTabelaTrocasCategoria(env);
    const troca = await env.DB.prepare("SELECT * FROM registration_category_changes WHERE order_nsu=? LIMIT 1").bind(orderNsu).first();
    if (!troca) return resposta({ sucesso: false, mensagem: "Pedido não localizado." }, 404);
    return await processarPagamentoComplementoTroca(env,troca,transactionNsu,invoiceSlug,body.capture_method,String(body.receipt_url||""));
  }

  // O webhook não possui assinatura: confirme a transação diretamente na InfinitePay.
  const handle = env.INFINITEPAY_HANDLE || "itaitingamtbrace";
  let verificacao;
  try {
    const confirmacao = await fetch("https://api.checkout.infinitepay.io/payment_check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle, order_nsu: orderNsu, transaction_nsu: transactionNsu, slug: invoiceSlug })
    });
    const rawConfirmacao = await confirmacao.text();
    try { verificacao = JSON.parse(rawConfirmacao); }
    catch (_) {
      console.error("Resposta inválida do payment_check:", rawConfirmacao.slice(0, 300));
      return resposta({ sucesso: false, mensagem: "Não foi possível validar o pagamento na InfinitePay." }, 502);
    }
    if (!confirmacao.ok) {
      console.error("Falha no payment_check:", confirmacao.status, rawConfirmacao.slice(0, 300));
      return resposta({ sucesso: false, mensagem: "A InfinitePay não confirmou a consulta do pagamento." }, 502);
    }
  } catch (erro) {
    console.error("Erro ao consultar payment_check:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Falha ao consultar a confirmação do pagamento." }, 502);
  }

  if (verificacao.success !== true || verificacao.paid !== true) return resposta({ sucesso: false, mensagem: "Pagamento ainda não confirmado pela InfinitePay." }, 400);
  if (Number(verificacao.amount) !== Number(item.amount_cents)) {
    console.error("Valor divergente no payment_check:", { orderNsu, esperado: Number(item.amount_cents), confirmado: Number(verificacao.amount) });
    return resposta({ sucesso: false, mensagem: "O valor confirmado não corresponde ao valor da inscrição." }, 400);
  }
  if (String(item.payment_status || "").toUpperCase() === "PAGO" && String(item.transaction_nsu || "") !== transactionNsu) {
    return resposta({ sucesso: false, mensagem: "Este pedido já foi confirmado com outra transação." }, 409);
  }

  const metodoRaw = String(verificacao.capture_method || body.capture_method || "").toLowerCase();
  const metodo = metodoRaw === "credit_card" ? "Cartão de crédito" : metodoRaw === "pix" ? "PIX" : metodoRaw;
  await env.DB.prepare(`
    UPDATE registrations
    SET payment_status='PAGO',
        registration_status=CASE WHEN email IS NOT NULL AND trim(email)<>''
          AND birth_date IS NOT NULL AND sex IS NOT NULL AND phone IS NOT NULL
          AND state IS NOT NULL AND city IS NOT NULL
          THEN 'CONFIRMADO' ELSE 'PENDENTE' END,
        payment_method=?, transaction_nsu=?, payment_proof_key=COALESCE(NULLIF(?,''),payment_proof_key),
        payment_date=COALESCE(payment_date, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND event_id=? AND order_nsu=?
  `).bind(metodo, transactionNsu, String(body.receipt_url || ""), item.id, item.event_id, orderNsu).run();

  if (item.pair_id) {
    const parceiro=await env.DB.prepare("SELECT id,amount_cents FROM registrations WHERE event_id=? AND pair_id=? AND id<>? LIMIT 1").bind(item.event_id,item.pair_id,item.id).first();
    // No pagamento integral, o Atleta 2 tem valor zero e fica coberto pelo Atleta 1.
    // No pagamento dividido, cada atleta só é marcado como pago pela própria transação.
    if(parceiro && Number(parceiro.amount_cents||0)===0){
      await env.DB.prepare(`
        UPDATE registrations
        SET payment_status='PAGO',
            registration_status=CASE WHEN email IS NOT NULL AND trim(email)<>''
              AND birth_date IS NOT NULL AND sex IS NOT NULL AND phone IS NOT NULL
              AND state IS NOT NULL AND city IS NOT NULL
              THEN 'CONFIRMADO' ELSE 'PENDENTE' END,
            updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND event_id=?
      `).bind(parceiro.id,item.event_id).run();
    }
  }

  // Mantém a proteção contra notificações duplicadas.
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS registration_email_notifications (
        order_nsu TEXT PRIMARY KEY,
        sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `).run();

    const reservaEmail = await env.DB.prepare(`
      INSERT OR IGNORE INTO registration_email_notifications (order_nsu)
      VALUES (?)
    `).bind(orderNsu).run();

    const reservado = Number(reservaEmail?.meta?.changes || 0) > 0;

    if (reservado && env.GAS_WEBAPP_URL && env.GAS_UPLOAD_SECRET) {
      const emailResp = await fetch(env.GAS_WEBAPP_URL, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body: JSON.stringify({
          action: "emailPagamentoConfirmadoWorker",
          internalSecret: env.GAS_UPLOAD_SECRET,
          dados: {
            numeroInscricao: item.registration_number,
            nome: item.name,
            email: item.email,
            categoria: item.category_name,
            valor: Number(item.amount_cents || 0) / 100,
            evento: item.event_id
          }
        }),
        redirect: "follow"
      });

      const emailRaw = await emailResp.text();
      let emailJson = {};

      try {
        emailJson = JSON.parse(emailRaw);
      } catch (_) {}

      if (!emailResp.ok || emailJson.sucesso !== true) {
        await env.DB.prepare(`
          DELETE FROM registration_email_notifications
          WHERE order_nsu=?
        `).bind(orderNsu).run();

        console.error(
          "Apps Script não confirmou o envio do e-mail:",
          emailRaw.slice(0, 500)
        );
      }
    }
  } catch (e) {
    console.error(
      "Falha ao solicitar e-mail de confirmação:",
      e?.message || String(e)
    );
  }

  return resposta({
    sucesso: true,
    dados: {
      atualizado: true,
      order_nsu: orderNsu,
      transaction_nsu: transactionNsu,
      pairId: item.pair_id || null
    }
  });
}

function validarCpfWorker(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  let soma=0; for(let i=0;i<9;i++) soma+=Number(cpf[i])*(10-i);
  let resto=soma%11, d1=resto<2?0:11-resto; if(d1!==Number(cpf[9])) return false;
  soma=0; for(let i=0;i<10;i++) soma+=Number(cpf[i])*(11-i);
  resto=soma%11; let d2=resto<2?0:11-resto; return d2===Number(cpf[10]);
}


async function editarInscricaoD1(request, env) {
  const body = await request.json().catch(() => ({}));
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);

  const evento = String(body.evento || "").trim().toUpperCase();
  const identificador = String(body.id || "").trim();
  const nome = String(body.nome || "").trim();
  const cpf = String(body.cpf || "").replace(/\D/g, "");
  const email = String(body.email || "").trim();
  const telefone = String(body.telefone || "").trim();
  const dataNascimento = String(body.dataNascimento ?? "").trim();
  const sexo = String(body.sexo ?? "").trim().toUpperCase();
  const estado = String(body.estado ?? "").trim().toUpperCase();
  const cidade = String(body.cidade ?? "").trim();
  const pcd = String(body.pcd ?? "").trim();
  const equipe = String(body.equipe ?? "").trim();
  const categoria = String(body.categoria || "").trim();
  const observacao = String(body.observacao || "").trim();
  const cortesiaSolicitada = body.cortesia === true || String(body.cortesia || "").toLowerCase() === "true";
  // O valor não é editável diretamente nesta rotina. Ele só é recalculado
  // por mudança de categoria ou retirada de cortesia.

  if (!evento || evento.length > 100 || !identificador) return resposta({ sucesso: false, mensagem: "Evento ou inscrição inválidos." }, 400);
  if (!(await acessoEventoPermitido(admin, evento, env))) return resposta({ sucesso: false, mensagem: "Você não possui acesso a este evento." }, 403);
  if (!nome || nome.length > 160) return resposta({ sucesso: false, mensagem: "Informe um nome válido para o atleta." }, 400);
  if (!validarCpfWorker(cpf)) return resposta({ sucesso: false, mensagem: "Informe um CPF válido." }, 400);
  if (email && (email.length > 180 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
  return resposta({ sucesso: false, mensagem: "Informe um e-mail válido." }, 400);
}
  if (telefone.length > 40) return resposta({ sucesso: false, mensagem: "Telefone inválido." }, 400);
  if (dataNascimento && !/^\d{4}-\d{2}-\d{2}$/.test(dataNascimento)) return resposta({ sucesso: false, mensagem: "Data de nascimento inválida." }, 400);
  if (sexo && !["MASCULINO","FEMININO"].includes(sexo)) return resposta({ sucesso: false, mensagem: "Selecione um sexo válido." }, 400);
  if (estado && !/^[A-Z]{2}$/.test(estado)) return resposta({ sucesso: false, mensagem: "Informe uma UF válida com duas letras." }, 400);
  if (cidade.length > 120 || pcd.length > 80 || equipe.length > 120) return resposta({ sucesso: false, mensagem: "Cidade, PCD ou equipe excede o limite permitido." }, 400);
  if (!categoria || categoria.length > 160) return resposta({ sucesso: false, mensagem: "Selecione uma categoria válida." }, 400);
  if (observacao.length > 2000) return resposta({ sucesso: false, mensagem: "A observação deve ter até 2.000 caracteres." }, 400);

  const atual = await env.DB.prepare(`
    SELECT id, registration_number, category_name, category_id, batch_id, created_at,
           pair_id, payment_status, is_courtesy, amount_cents,
           birth_date, sex, state, city, pcd, team
    FROM registrations
    WHERE event_id = ? AND (registration_number = ? OR id = ?)
    LIMIT 1
  `).bind(evento, identificador, identificador).first();
  if (!atual) return resposta({ sucesso: false, mensagem: "Inscrição não encontrada neste evento." }, 404);

  // Em inscrições de dupla, a cortesia e o pagamento pertencem ao grupo,
  // não a apenas um dos atletas.
  const membrosDupla = atual.pair_id
    ? await env.DB.prepare(`
        SELECT id, registration_number, payment_status, is_courtesy,
               email, phone, birth_date, sex, state, city
        FROM registrations
        WHERE event_id = ? AND pair_id = ?
        ORDER BY registration_number
      `).bind(evento, atual.pair_id).all()
    : { results: [atual] };
  const membros = membrosDupla.results || [];
  if (atual.pair_id && membros.length !== 2) {
    return resposta({ sucesso: false, mensagem: "Não foi possível localizar os dois atletas desta dupla. A cortesia não foi alterada." }, 409);
  }

  const cortesiaAtual = membros.some(x => Number(x.is_courtesy || 0) === 1);
  const removendoCortesia = cortesiaAtual && !cortesiaSolicitada;
  // PAGO por cortesia pode voltar a PENDENTE. Pagamento real confirmado continua protegido.
  const pagamentoRealizado = membros.some(x =>
    String(x.payment_status || "").toUpperCase() === "PAGO" &&
    Number(x.is_courtesy || 0) !== 1
  );
  if (pagamentoRealizado && cortesiaSolicitada !== cortesiaAtual) {
    return resposta({ sucesso: false, mensagem: "Não é possível alterar a condição de cortesia de uma inscrição com pagamento real confirmado." }, 409);
  }

  const categoriaExiste = await env.DB.prepare(
    "SELECT id, route_id, is_local, participation_type FROM categories WHERE event_id = ? AND lower(name) = lower(?) LIMIT 1"
  ).bind(evento, categoria).first();
  if (!categoriaExiste) return resposta({ sucesso: false, mensagem: "A categoria selecionada não pertence a este evento." }, 400);
  if (atual.pair_id && String(atual.category_name || "").toLowerCase() !== categoria.toLowerCase()) {
    return resposta({ sucesso: false, mensagem: "Esta inscrição pertence a uma dupla. Para preservar a categoria compartilhada, não é possível alterar a categoria de apenas um atleta." }, 409);
  }

  const cpfDuplicado = await env.DB.prepare("SELECT id FROM registrations WHERE event_id = ? AND cpf_normalized = ? AND id <> ? LIMIT 1").bind(evento, cpf, atual.id).first();
  if (cpfDuplicado) return resposta({ sucesso: false, mensagem: "Este CPF já está vinculado a outra inscrição neste evento." }, 409);

  try {
    // Recalcula o preço quando a categoria muda ou quando uma cortesia é retirada.
    // Usa o lote associado à inscrição; para registros antigos sem batch_id,
    // recupera o lote vigente na data original da inscrição.
    // O valor só muda por troca de categoria ou retirada de cortesia.
    // Em qualquer outra edição, preserva-se o valor atual de cada atleta.
    let valorRestauradoCentavos = Number(atual.amount_cents || 0);
    const categoriaMudou = String(atual.category_id || "") !== String(categoriaExiste.id);
    // Inscrição com pagamento confirmado não pode trocar de categoria pela edição comum.
    // A validação considera os dois atletas quando a inscrição pertence a uma dupla.
    const existePagamentoConfirmado = membros.some(x =>
      String(x.payment_status || "").toUpperCase() === "PAGO"
    );
    if (categoriaMudou && existePagamentoConfirmado) {
      return resposta({
        sucesso: false,
        mensagem: "Não é possível alterar a categoria de uma inscrição paga pela edição comum. Os demais dados cadastrais podem ser corrigidos normalmente."
      }, 409);
    }
    const precisaRecalcularPreco = categoriaMudou || removendoCortesia;
    if (precisaRecalcularPreco) {
      let lotePreco = null;
      if (atual.batch_id) {
        lotePreco = await env.DB.prepare("SELECT id,general_amount_cents,local_amount_cents,double_amount_cents,amount_cents FROM batches WHERE id=? AND event_id=? LIMIT 1").bind(atual.batch_id, evento).first();
      }
      const dataReferencia = String(atual.created_at || "").slice(0, 10);
      if (!lotePreco && /^\d{4}-\d{2}-\d{2}$/.test(dataReferencia)) {
        lotePreco = await env.DB.prepare("SELECT id,general_amount_cents,local_amount_cents,double_amount_cents,amount_cents FROM batches WHERE event_id=? AND date(start_date)<=date(?) AND date(end_date)>=date(?) ORDER BY date(start_date) DESC,created_at DESC LIMIT 1").bind(evento, dataReferencia, dataReferencia).first();
      }
      if (!lotePreco) return resposta({sucesso:false,mensagem:"Não foi possível calcular o valor: lote da inscrição não localizado. Verifique o lote antes de alterar a categoria."},409);
      let tabelaPreco = lotePreco;
      if (categoriaExiste.route_id) {
        const porPercurso = await env.DB.prepare("SELECT general_amount_cents,local_amount_cents,double_amount_cents FROM batch_route_prices WHERE batch_id=? AND route_id=? AND event_id=? LIMIT 1").bind(lotePreco.id, categoriaExiste.route_id, evento).first();
        if (!porPercurso) return resposta({sucesso:false,mensagem:"O lote selecionado não possui preço configurado para o percurso da nova categoria."},409);
        tabelaPreco = porPercurso;
      }
      const tipoDupla = Boolean(atual.pair_id) || String(categoriaExiste.participation_type || "").toUpperCase()==="DUPLA";
      valorRestauradoCentavos = tipoDupla
        ? Number(tabelaPreco.double_amount_cents ?? tabelaPreco.general_amount_cents ?? lotePreco.amount_cents ?? 0)
        : (Number(categoriaExiste.is_local || 0)===1 ? Number(tabelaPreco.local_amount_cents ?? tabelaPreco.general_amount_cents ?? lotePreco.amount_cents ?? 0) : Number(tabelaPreco.general_amount_cents ?? lotePreco.amount_cents ?? 0));
      if (!Number.isFinite(valorRestauradoCentavos) || valorRestauradoCentavos<=0) return resposta({sucesso:false,mensagem:"O lote não possui um valor válido configurado para a categoria selecionada."},409);
    }

    const atualizarAtleta = env.DB.prepare(`
      UPDATE registrations
      SET name = ?, cpf = ?, cpf_normalized = ?, email = ?, phone = ?,
          birth_date = ?, sex = ?, state = ?, city = ?, pcd = ?, team = ?,
          category_id = ?, category_name = ?, amount_cents = ?, is_courtesy = ?, notes = ?,
          payment_status = CASE
            WHEN ? = 1 THEN 'PAGO'
            WHEN ? = 1 THEN 'PENDENTE'
            ELSE payment_status
          END,
          registration_status = CASE
            WHEN ? = 1 THEN 'CONFIRMADO'
            WHEN ? = 1 THEN 'PENDENTE'
            WHEN UPPER(COALESCE(registration_status,'')) = 'CANCELADO' THEN 'CANCELADO'
            WHEN UPPER(COALESCE(payment_status,'')) = 'PAGO' THEN
              CASE
                WHEN TRIM(COALESCE(email,'')) <> ''
                 AND TRIM(COALESCE(phone,'')) <> ''
                 AND TRIM(COALESCE(birth_date,'')) <> ''
                 AND TRIM(COALESCE(sex,'')) <> ''
                 AND TRIM(COALESCE(state,'')) <> ''
                 AND TRIM(COALESCE(city,'')) <> ''
                THEN 'CONFIRMADO'
                ELSE 'PENDENTE'
              END
            ELSE registration_status
          END,
          checkout_url = CASE WHEN ? = 1 THEN NULL ELSE checkout_url END,
          order_nsu = CASE WHEN ? = 1 THEN NULL ELSE order_nsu END,
          payment_method = CASE WHEN ? = 1 THEN NULL ELSE payment_method END,
          transaction_nsu = CASE WHEN ? = 1 THEN NULL ELSE transaction_nsu END,
          payment_proof_key = CASE WHEN ? = 1 THEN NULL ELSE payment_proof_key END,
          payment_date = CASE WHEN ? = 1 THEN NULL ELSE payment_date END,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND event_id = ?
    `).bind(
      nome, cpf, cpf, email, telefone,
      dataNascimento || null, sexo || null, estado || null, cidade || null, pcd || null, equipe || null,
      categoriaExiste.id, categoria,
      cortesiaSolicitada ? 0 : (atual.pair_id
        ? (removendoCortesia ? valorRestauradoCentavos : Number(atual.amount_cents || 0))
        : (precisaRecalcularPreco ? valorRestauradoCentavos : Number(atual.amount_cents || 0))),
      cortesiaSolicitada ? 1 : 0,
      observacao,
      cortesiaSolicitada ? 1 : 0,
      removendoCortesia ? 1 : 0,
      cortesiaSolicitada ? 1 : 0,
      removendoCortesia ? 1 : 0,
      removendoCortesia ? 1 : 0,
      removendoCortesia ? 1 : 0,
      removendoCortesia ? 1 : 0,
      removendoCortesia ? 1 : 0,
      removendoCortesia ? 1 : 0,
      removendoCortesia ? 1 : 0,
      atual.id, evento
    );

    if (atual.pair_id) {
      // Mantém o valor financeiro integral somente no Atleta 1.
      // Cortesia e pagamento são aplicados ao grupo inteiro.
      const atualizarDupla = env.DB.prepare(`
        UPDATE registrations
        SET amount_cents = CASE
              WHEN ? = 1 THEN 0
              WHEN ? = 1 THEN CASE
                WHEN registration_number LIKE '%-1' THEN ?
                ELSE 0
              END
              ELSE amount_cents
            END,
            is_courtesy = ?,
            payment_status = CASE
              WHEN ? = 1 THEN 'PAGO'
              WHEN ? = 1 THEN 'PENDENTE'
              ELSE payment_status
            END,
            registration_status = CASE
              WHEN ? = 1 THEN
                CASE
                  WHEN TRIM(COALESCE(email,'')) <> ''
                   AND TRIM(COALESCE(phone,'')) <> ''
                   AND TRIM(COALESCE(birth_date,'')) <> ''
                   AND TRIM(COALESCE(sex,'')) <> ''
                   AND TRIM(COALESCE(state,'')) <> ''
                   AND TRIM(COALESCE(city,'')) <> ''
                  THEN 'CONFIRMADO'
                  ELSE 'PENDENTE'
                END
              WHEN ? = 1 THEN 'PENDENTE'
              ELSE registration_status
            END,
            checkout_url = CASE WHEN ? = 1 THEN NULL ELSE checkout_url END,
            order_nsu = CASE WHEN ? = 1 THEN NULL ELSE order_nsu END,
            payment_method = CASE WHEN ? = 1 THEN NULL ELSE payment_method END,
            transaction_nsu = CASE WHEN ? = 1 THEN NULL ELSE transaction_nsu END,
            payment_proof_key = CASE WHEN ? = 1 THEN NULL ELSE payment_proof_key END,
            payment_date = CASE WHEN ? = 1 THEN NULL ELSE payment_date END,
            updated_at = CURRENT_TIMESTAMP
        WHERE event_id = ? AND pair_id = ?
      `).bind(
        cortesiaSolicitada ? 1 : 0,
        removendoCortesia ? 1 : 0,
        valorRestauradoCentavos,
        cortesiaSolicitada ? 1 : 0,
        cortesiaSolicitada ? 1 : 0,
        removendoCortesia ? 1 : 0,
        cortesiaSolicitada ? 1 : 0,
        removendoCortesia ? 1 : 0,
        removendoCortesia ? 1 : 0,
        removendoCortesia ? 1 : 0,
        removendoCortesia ? 1 : 0,
        removendoCortesia ? 1 : 0,
        removendoCortesia ? 1 : 0,
        removendoCortesia ? 1 : 0,
        evento,
        atual.pair_id
      );
      await env.DB.batch([atualizarAtleta, atualizarDupla]);
    } else {
      await atualizarAtleta.run();
    }

    const detalheRequest = new Request(request.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: body.token, evento, id: atual.registration_number })
    });
    return await obterDetalheInscricao(detalheRequest, env);
  } catch (erro) {
    console.error("ERRO AO EDITAR INSCRIÇÃO:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível atualizar a inscrição no D1." }, 500);
  }
}

async function obterDetalheInscricao(request, env) {
  const body = await request.json();
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);
  const evento = String(body.evento || "").trim().toUpperCase();
  const identificador = String(body.id || "").trim();
  if (!identificador || !evento || evento.length > 100) {
    return resposta({ sucesso: false, mensagem: "Informe uma inscrição válida." }, 400);
  }
  const item = await env.DB.prepare(`
    SELECT id, registration_number, name, cpf, email, phone, category_name,
      payment_status, registration_status, amount_cents, is_courtesy, created_at, notes,
      order_nsu, payment_method, transaction_nsu, payment_proof_key, payment_date, checkout_url,
      birth_date, state, city, pcd, team, event_id, sex, pair_id
    FROM registrations
    WHERE event_id = ? AND (registration_number = ? OR id = ?)
    LIMIT 1
  `).bind(evento, identificador, identificador).first();
  if (!item) return resposta({ sucesso: false, mensagem: "Inscrição não encontrada." }, 404);
  const docsResult = await env.DB.prepare(`SELECT file_name, object_key, content_type FROM registration_documents WHERE registration_id=? ORDER BY created_at`).bind(item.id).all();
  const arquivos = (docsResult.results || []).filter(d => String(d.object_key || "").startsWith("drive:")).map(d => ({ nome:d.file_name, fileId:String(d.object_key).slice(6), mimeType:d.content_type || "application/octet-stream", viaWorker:true }));
  const descontoGrupo = item.pair_id
    ? await env.DB.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total, MAX(CASE WHEN TRIM(COALESCE(checkout_url,''))<>'' THEN checkout_url END) AS checkout_url FROM registrations WHERE event_id=? AND pair_id=?").bind(evento,item.pair_id).first()
    : {total:item.amount_cents || 0, checkout_url:item.checkout_url || ""};
  const historicoDescontos = await env.DB.prepare(
    "SELECT id,discount_type,input_value,reason,amount_before_cents,discount_cents,amount_after_cents,admin_name,created_at FROM registration_discount_history WHERE event_id=? AND ((pair_id IS NOT NULL AND pair_id=?) OR (pair_id IS NULL AND registration_id=?)) ORDER BY created_at DESC,id DESC"
  ).bind(evento,item.pair_id || "",item.id).all();
  await garantirTabelaTrocasCategoria(env);
  const historicoTrocasResult=await env.DB.prepare("SELECT id,previous_category_name,new_category_name,amount_before_cents,amount_due_cents,status,checkout_url,order_nsu,transaction_nsu,admin_name,reason,created_at,paid_at,applied_at FROM registration_category_changes WHERE event_id=? AND ((pair_id IS NOT NULL AND pair_id=?) OR (pair_id IS NULL AND registration_id=?)) ORDER BY created_at DESC,id DESC").bind(evento,item.pair_id||"",item.id).all();
  const trocasCategoria=(historicoTrocasResult.results||[]).map(t=>({id:t.id,categoriaAnterior:t.previous_category_name,categoriaNova:t.new_category_name,valorAnterior:Number(t.amount_before_cents||0)/100,complemento:Number(t.amount_due_cents||0)/100,status:t.status,checkoutUrl:t.checkout_url||"",orderNsu:t.order_nsu||"",transactionNsu:t.transaction_nsu||"",administrador:t.admin_name||"Administrador",motivo:t.reason||"",data:t.created_at||"",dataPagamento:t.paid_at||"",aplicadaEm:t.applied_at||""}));
  const descontos = (historicoDescontos.results || []).map(d => ({
    id:d.id,tipo:d.discount_type,valorInformado:Number(d.input_value || 0),motivo:d.reason || "",
    valorOriginal:Number(d.amount_before_cents || 0)/100,valorDesconto:Number(d.discount_cents || 0)/100,
    valorFinal:Number(d.amount_after_cents || 0)/100,administrador:d.admin_name || "Administrador",data:d.created_at || ""
  }));
  return resposta({ sucesso: true, dados: {
    id: item.id, numeroInscricao: item.registration_number, nome: item.name,
    cpf: item.cpf || "", email: item.email || "", telefone: item.phone || "",
    categoria: item.category_name || "", pagamento: item.payment_status,
    statusInscricao: item.registration_status, valor: Number(item.amount_cents || 0) / 100,
     cortesia: Number(item.is_courtesy || 0) === 1,
    valorGrupo: Number(descontoGrupo?.total || 0) / 100,
    historicoDescontos: descontos,
    dataInscricao: item.created_at || "", observacao: item.notes || "",
    orderNsu: item.order_nsu || "", formaPagamento: item.payment_method || "",
    transactionNsu: item.transaction_nsu || "", receiptUrl: item.payment_proof_key || "", comprovanteUrl: item.payment_proof_key || "",
    dataPagamento: item.payment_date || "", checkoutUrl: descontoGrupo?.checkout_url || item.checkout_url || "",
    dataNascimento: item.birth_date || "", estado: item.state || "", cidade: item.city || "",
    pcd: item.pcd || "", equipe: item.team || "", evento: item.event_id,
sexo: item.sex || "",
pairId: item.pair_id || "",

    arquivos, documentos: arquivos
  }});
}

/* =====================================================
   CATEGORIAS E LOTES - CADASTROS ADMINISTRATIVOS
   ===================================================== */

function catalogoAtivo(valor) {
  return valor === true || valor === 1 ||
    ["SIM", "TRUE", "1", "ATIVO"].includes(String(valor ?? "").trim().toUpperCase());
}

function documentosCategoria(valor) {
  const permitidos = new Set(["RG", "CPF", "CERTIDAO", "COMPROVANTE_RESIDENCIA"]);
  let itens = [];
  if (Array.isArray(valor)) itens = valor;
  else if (valor) {
    try {
      const parsed = JSON.parse(String(valor));
      itens = Array.isArray(parsed) ? parsed : String(valor).split("|");
    } catch {
      itens = String(valor).split("|");
    }
  }
  return [...new Set(itens.map(x => String(x || "").trim().toUpperCase()).filter(x => permitidos.has(x)))];
}

function dataCatalogo(valor) {
  const s = String(valor || "").trim();
  if (!s) return null;
  // Inputs datetime-local chegam como YYYY-MM-DDTHH:mm; manter como texto local.
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?$/.test(s)) {
    throw new Error("Data inválida.");
  }
  return s;
}

async function criarDespesaD1(request, env, body) {
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);

  const evento = String(body.evento || "").trim().toUpperCase();
  if (!evento || evento.length > 100) {
    return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);
  }

  const nome = String(body.nome || "").trim();
  const fornecedorEmpresa = String(body.fornecedorEmpresa || "").trim();
  const responsavel = String(body.responsavel || "").trim();
  const contatoFornecedor = String(body.contatoFornecedor || "").trim();
  const observacao = String(body.observacao || "").trim();
  const valor = Number(body.valor);

  if (!nome) return resposta({ sucesso: false, mensagem: "Informe o nome da despesa." }, 400);
  if (!Number.isFinite(valor) || valor <= 0 || valor > 999999999) {
    return resposta({ sucesso: false, mensagem: "Informe um valor válido para a despesa." }, 400);
  }

  try {
    const eventoExiste = await env.DB.prepare("SELECT id FROM events WHERE id = ? LIMIT 1").bind(evento).first();
    if (!eventoExiste) return resposta({ sucesso: false, mensagem: "Evento não encontrado." }, 404);

    const id = crypto.randomUUID();
    const amountCents = Math.round(valor * 100);
    const inserida = await env.DB.prepare(`
      INSERT INTO expenses (
        id, event_id, expense_number, name, supplier_company,
        responsible, supplier_contact, amount_cents, status, notes
      )
      SELECT ?, ?, COALESCE(MAX(expense_number), 0) + 1, ?, ?, ?, ?, ?, 'PENDENTE', ?
      FROM expenses
      WHERE event_id = ?
      RETURNING expense_number
    `).bind(
      id, evento, nome, fornecedorEmpresa, responsavel,
      contatoFornecedor, amountCents, observacao, evento
    ).first();

    if (!inserida) throw new Error("O banco não retornou o número da despesa criada.");

    return resposta({
      sucesso: true,
      mensagem: "Despesa cadastrada com sucesso.",
      dados: {
        id,
        numero: Number(inserida.expense_number),
        evento,
        nome,
        valor: amountCents / 100,
        fornecedorEmpresa,
        responsavel,
        contatoFornecedor,
        observacao,
        status: "Pendente"
      }
    });
  } catch (erro) {
    console.error("ERRO AO CADASTRAR DESPESA:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível cadastrar a despesa no D1." }, 500);
  }
}

async function editarDespesaD1(env, body) {
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);

  const evento = String(body.evento || "").trim().toUpperCase();
  const numero = Number(body.numero);
  const nome = String(body.nome || "").trim();
  const fornecedorEmpresa = String(body.fornecedorEmpresa || "").trim();
  const responsavel = String(body.responsavel || "").trim();
  const contatoFornecedor = String(body.contatoFornecedor || "").trim();
  const observacao = String(body.observacao || "").trim();
  const valor = Number(body.valor);

  if (!evento || evento.length > 100) return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);
  if (!Number.isInteger(numero) || numero <= 0) return resposta({ sucesso: false, mensagem: "Número da despesa inválido." }, 400);
  if (!nome) return resposta({ sucesso: false, mensagem: "Informe o nome da despesa." }, 400);
  if (!Number.isFinite(valor) || valor <= 0 || valor > 999999999) return resposta({ sucesso: false, mensagem: "Informe um valor válido para a despesa." }, 400);

  try {
    const atual = await env.DB.prepare("SELECT id, status, amount_cents FROM expenses WHERE event_id = ? AND expense_number = ? LIMIT 1").bind(evento, numero).first();
    if (!atual) return resposta({ sucesso: false, mensagem: "Despesa não encontrada." }, 404);
    const pagamentos = await env.DB.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM expense_payments WHERE expense_id=?").bind(atual.id).first();
    const jaPago = Number(pagamentos.total||0) || (String(atual.status||"").toUpperCase()==="PAGO" ? Number(atual.amount_cents||0) : 0);
    if (Math.round(valor*100) < jaPago) return resposta({sucesso:false,mensagem:"O valor da despesa não pode ficar abaixo do total já pago."},400);

    await env.DB.prepare(`
      UPDATE expenses
      SET name = ?, supplier_company = ?, responsible = ?, supplier_contact = ?,
          amount_cents = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
      WHERE event_id = ? AND expense_number = ?
    `).bind(nome, fornecedorEmpresa, responsavel, contatoFornecedor, Math.round(valor * 100), observacao, evento, numero).run();

    return resposta({ sucesso: true, mensagem: "Despesa atualizada com sucesso.", dados: { numero, evento, nome, valor, fornecedorEmpresa, responsavel, contatoFornecedor, observacao } });
  } catch (erro) {
    console.error("ERRO AO EDITAR DESPESA:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível atualizar a despesa no D1." }, 500);
  }
}

async function excluirDespesaD1(env, body) {
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);

  const evento = String(body.evento || "").trim().toUpperCase();
  const numero = Number(body.numero);
  if (!evento || evento.length > 100) return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);
  if (!Number.isInteger(numero) || numero <= 0) return resposta({ sucesso: false, mensagem: "Número da despesa inválido." }, 400);

  try {
    const atual = await env.DB.prepare("SELECT id, status, amount_cents FROM expenses WHERE event_id = ? AND expense_number = ? LIMIT 1").bind(evento, numero).first();
    if (!atual) return resposta({ sucesso: false, mensagem: "Despesa não encontrada." }, 404);

    const pagamentos = await env.DB.prepare(
      "SELECT COALESCE(SUM(amount_cents),0) AS total FROM expense_payments WHERE expense_id = ?"
    ).bind(atual.id).first();
    const totalPagoCentavos = Number(pagamentos?.total || 0);
    const statusPagamento = String(atual.status || "").trim().toUpperCase();
    const statusComPagamento = ["PAGO", "PARCIAL", "PARCIALMENTE PAGO"].includes(statusPagamento);

    if (totalPagoCentavos > 0 || statusComPagamento) {
      return resposta({
        sucesso: false,
        mensagem: "Esta despesa possui pagamento registrado e não pode ser excluída."
      }, 409);
    }

    await env.DB.prepare("DELETE FROM expenses WHERE event_id = ? AND expense_number = ?").bind(evento, numero).run();
    return resposta({ sucesso: true, mensagem: "Despesa excluída com sucesso.", dados: { numero, evento } });
  } catch (erro) {
    console.error("ERRO AO EXCLUIR DESPESA:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível excluir a despesa no D1." }, 500);
  }
}

async function listarDespesasD1(request, env, body = null) {
  body = body || await request.json();
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);

  const evento = String(body.evento || "").trim().toUpperCase();
  if (!evento || evento.length > 100) {
    return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);
  }

  const eventoExiste = await env.DB.prepare("SELECT id FROM events WHERE id = ? LIMIT 1").bind(evento).first();
  if (!eventoExiste) return resposta({ sucesso: false, mensagem: "Evento não encontrado." }, 404);

  try {
    const result = await env.DB.prepare(`
      SELECT id, expense_number, name, supplier_company, amount_cents,
             responsible, supplier_contact, status, due_date, payment_date, payment_method,
             payment_observation, notes, created_at,
             (SELECT COALESCE(SUM(ep.amount_cents),0) FROM expense_payments ep WHERE ep.expense_id=expenses.id) AS paid_cents
      FROM expenses
      WHERE event_id = ?
      ORDER BY expense_number DESC
    `).bind(evento).all();

    const despesas = await Promise.all((result.results || []).map(async item => {
      const historico = await env.DB.prepare(`
        SELECT p.id, p.amount_cents, p.payment_date, p.payment_method, p.observation, p.created_at
        FROM expense_payments p WHERE p.expense_id=? ORDER BY p.payment_date, p.created_at
      `).bind(item.id).all();
      const pagamentos = await Promise.all((historico.results||[]).map(async pay => {
        const anexos = await env.DB.prepare(`SELECT drive_file_id,file_name,description,drive_url,created_at FROM expense_payment_attachments WHERE payment_id=? ORDER BY created_at`).bind(pay.id).all();
        return { id:pay.id, valor:Number(pay.amount_cents||0)/100, data:pay.payment_date||"", forma:pay.payment_method||"", observacao:pay.observation||"", anexos:(anexos.results||[]).map(a=>({fileId:a.drive_file_id,nome:a.file_name,descricao:a.description,url:a.drive_url||"",criadoEm:a.created_at||""})) };
      }));
      const pago = Number(item.paid_cents||0) || (String(item.status||"").toUpperCase()==="PAGO" ? Number(item.amount_cents||0) : 0);
      return {
        id: item.id,
        numero: Number(item.expense_number || 0),
        evento,
        nome: item.name || "",
        valor: Number(item.amount_cents || 0) / 100,
        fornecedorEmpresa: item.supplier_company || "",
        responsavel: item.responsible || "",
        contatoFornecedor: item.supplier_contact || "",
        status: pago >= Number(item.amount_cents||0) && Number(item.amount_cents||0)>0 ? "Pago" : pago>0 ? "Parcialmente pago" : "Pendente",
        valorPago: pago/100,
        saldoRestante: Math.max(0,Number(item.amount_cents||0)-pago)/100,
        observacao: item.notes || "",
        criadoEm: item.created_at || "",
        dataPagamento: pagamentos.length ? pagamentos[pagamentos.length-1].data : item.payment_date || "",
        formaPagamento: pagamentos.length ? pagamentos[pagamentos.length-1].forma : item.payment_method || "",
        observacaoPagamento: pagamentos.length ? pagamentos[pagamentos.length-1].observacao : item.payment_observation || "",
        comprovantePagamento: "",
        pagamentos
      };
    }));

    return resposta({ sucesso: true, dados: { evento, despesas } });
  } catch (erro) {
    console.error("ERRO AO LISTAR DESPESAS:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível consultar as despesas no D1." }, 500);
  }
}


async function chamarGasArquivoInscricao(env, payload) {
  if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) throw new Error("Integração segura com Google Drive não configurada no Worker.");
  const upstream = await fetch(env.GAS_WEBAPP_URL, { method:"POST", headers:{"Content-Type":"text/plain;charset=utf-8"}, body:JSON.stringify({...payload,internalSecret:env.GAS_UPLOAD_SECRET}), redirect:"follow" });
  const raw = await upstream.text();
  let result; try { result = JSON.parse(raw); } catch (_) { throw new Error("O Google Apps Script retornou uma resposta inválida."); }
  if (!upstream.ok || !result.sucesso) throw new Error(result.mensagem || "Não foi possível concluir a operação no Google Drive.");
  return result.dados || {};
}

async function sincronizarDocumentosInscricaoDrive(env, inscricao) {
  const dados = await chamarGasArquivoInscricao(env, { action:"listRegistrationFilesWorker", evento:inscricao.event_id, numero:inscricao.registration_number, cpf:inscricao.cpf || "" });
  const arquivos = Array.isArray(dados.arquivos) ? dados.arquivos : [];
  for (const arquivo of arquivos) {
    const fileId = String(arquivo.fileId || "").trim();
    if (!fileId) continue;
    const existente = await env.DB.prepare("SELECT id FROM registration_documents WHERE registration_id=? AND object_key=? LIMIT 1").bind(inscricao.id,"drive:"+fileId).first();
    if (existente) continue;
    await env.DB.prepare(`INSERT INTO registration_documents (id,registration_id,file_name,object_key,content_type) VALUES (?,?,?,?,?)`)
      .bind(`RDOC-${crypto.randomUUID().toUpperCase()}`,inscricao.id,String(arquivo.nome||"Documento"),"drive:"+fileId,String(arquivo.mimeType||"application/octet-stream")).run();
  }
}

async function gerenciarDocumentoInscricao(request, env) {
  const body = await request.json().catch(() => ({}));
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({sucesso:false,mensagem:"Sessão inválida ou expirada. Faça login novamente."},401);
  const evento = String(body.evento||"").trim().toUpperCase();
  const identificador = String(body.id||body.registrationNumber||"").trim();
  if (!evento || !identificador) return resposta({sucesso:false,mensagem:"Informe o evento e a inscrição."},400);
  if (!(await acessoEventoPermitido(admin,evento,env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento."},403);
  const inscricao = await env.DB.prepare(`
    SELECT id,registration_number,name,cpf,event_id FROM registrations
    WHERE event_id=? AND (registration_number=? OR id=?) LIMIT 1
  `).bind(evento,identificador,identificador).first();
  if (!inscricao) return resposta({sucesso:false,mensagem:"Inscrição não encontrada neste evento."},404);

  const action = String(body.action||"upload").trim().toLowerCase();
  try {
    if (action === "listar") {
      await sincronizarDocumentosInscricaoDrive(env,inscricao);
      const docs = await env.DB.prepare("SELECT file_name,object_key,content_type FROM registration_documents WHERE registration_id=? ORDER BY created_at").bind(inscricao.id).all();
      return resposta({sucesso:true,dados:{arquivos:(docs.results||[]).filter(d=>String(d.object_key||"").startsWith("drive:")).map(d=>({nome:d.file_name,fileId:String(d.object_key).slice(6),mimeType:d.content_type||"application/octet-stream",viaWorker:true}))}});
    }
    if (action !== "upload") return resposta({sucesso:false,mensagem:"Ação de documento inválida."},400);
    const fileName = String(body.fileName||body.nome||"").trim();
    const mimeType = String(body.mimeType||"").trim().toLowerCase();
    const base64 = String(body.fileBase64||body.arquivoBase64||"").trim();
    const permitidos = new Set(["application/pdf","image/jpeg","image/png","image/webp"]);
    if (!fileName || fileName.length>180) return resposta({sucesso:false,mensagem:"Nome de arquivo inválido."},400);
    if (!permitidos.has(mimeType)) return resposta({sucesso:false,mensagem:"Formato não permitido. Envie PDF, JPG, PNG ou WEBP."},400);
    if (!base64 || base64.length>7*1024*1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return resposta({sucesso:false,mensagem:"Arquivo vazio, inválido ou maior que 5 MB."},400);
    let bytes;
    try { const binary=atob(base64); bytes=new Uint8Array(binary.length); for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i); }
    catch (_) { return resposta({sucesso:false,mensagem:"O conteúdo do arquivo é inválido."},400); }
    if (!bytes.length || bytes.length>5*1024*1024) return resposta({sucesso:false,mensagem:"O arquivo deve ter no máximo 5 MB."},400);

    const salvo = await chamarGasArquivoInscricao(env,{
      action:"uploadAnexoInscricaoWorker",evento,numero:inscricao.registration_number,nome:fileName,mimeType,arquivoBase64:base64,
      nomeAtleta:inscricao.name,cpf:inscricao.cpf||"",tipoDocumento:String(body.tipoDocumento||"ANEXO")
    });
    if (!salvo.fileId) throw new Error("O Google Drive não retornou o identificador do arquivo.");
    const objectKey="drive:"+salvo.fileId;
    const existente=await env.DB.prepare("SELECT id FROM registration_documents WHERE registration_id=? AND object_key=? LIMIT 1").bind(inscricao.id,objectKey).first();
    if(!existente) await env.DB.prepare(`INSERT INTO registration_documents (id,registration_id,file_name,object_key,content_type) VALUES (?,?,?,?,?)`)
      .bind(`RDOC-${crypto.randomUUID().toUpperCase()}`,inscricao.id,String(salvo.nome||fileName),objectKey,String(salvo.mimeType||mimeType)).run();
    return resposta({sucesso:true,mensagem:"Arquivo enviado e vinculado à inscrição.",dados:{fileId:salvo.fileId,nome:salvo.nome||fileName,mimeType:salvo.mimeType||mimeType,viaWorker:true}});
  } catch(error) {
    console.error("ERRO AO GERENCIAR ANEXO DA INSCRIÇÃO:",error?.message||String(error));
    return resposta({sucesso:false,mensagem:error?.message||"Não foi possível salvar o arquivo da inscrição."},502);
  }
}

async function confirmarInscricaoPagaD1(env, body) {
  const evento = String(body.evento || "").trim().toUpperCase();
  const identificador = String(body.id || "").trim();
  if (!evento || !identificador) {
    return resposta({ sucesso: false, mensagem: "Informe o evento e a inscrição." }, 400);
  }

  const inscricao = await env.DB.prepare(`
    SELECT id, registration_number, payment_status, registration_status
    FROM registrations
    WHERE event_id = ? AND (registration_number = ? OR id = ?)
    LIMIT 1
  `).bind(evento, identificador, identificador).first();

  if (!inscricao) return resposta({ sucesso: false, mensagem: "Inscrição não encontrada neste evento." }, 404);
  if (String(inscricao.payment_status || "").toUpperCase() !== "PAGO") {
    return resposta({ sucesso: false, mensagem: "Só é possível confirmar uma inscrição com pagamento PAGO." }, 409);
  }
  if (String(inscricao.registration_status || "").toUpperCase() !== "PENDENTE") {
    return resposta({ sucesso: false, mensagem: "A inscrição não está pendente. Atualize os dados e tente novamente." }, 409);
  }

  // A confirmação manual não exige campos cadastrais: o operador assume
  // a decisão no ADM. O site público continua validando os dados no cadastro.
  const atualizado = await env.DB.prepare(`
    UPDATE registrations
    SET registration_status = 'CONFIRMADO', updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND event_id = ?
      AND UPPER(COALESCE(payment_status, '')) = 'PAGO'
      AND UPPER(COALESCE(registration_status, '')) = 'PENDENTE'
  `).bind(inscricao.id, evento).run();

  if (Number(atualizado?.meta?.changes || 0) !== 1) {
    return resposta({ sucesso: false, mensagem: "A inscrição foi alterada por outra operação. Atualize os dados e tente novamente." }, 409);
  }
  return resposta({
    sucesso: true,
    mensagem: "Inscrição confirmada administrativamente.",
    dados: { id: inscricao.id, numeroInscricao: inscricao.registration_number, statusInscricao: "CONFIRMADO" }
  });
}

async function alterarPagamentoInscricaoD1(env, body) {
  const evento=String(body.evento||"").trim().toUpperCase();
  const identificador=String(body.id||"").trim();
  const pagamento=String(body.pagamento||"").trim().toUpperCase();
  const formaRaw=String(body.formaPagamento||"").trim().toUpperCase();

  if(!evento||!identificador) return resposta({sucesso:false,mensagem:"Informe a inscrição."},400);
  if(!["PENDENTE","PAGO","CANCELADO"].includes(pagamento)) return resposta({sucesso:false,mensagem:"Status de pagamento inválido."},400);

  const inscricao=await env.DB.prepare(`
    SELECT id,registration_number,order_nsu,checkout_url,payment_status,pair_id,amount_cents,
           email,birth_date,sex,phone,state,city
    FROM registrations
    WHERE event_id=? AND (registration_number=? OR id=?)
    LIMIT 1
  `).bind(evento,identificador,identificador).first();

  if(!inscricao) return resposta({sucesso:false,mensagem:"Inscrição não encontrada neste evento."},404);

  if(pagamento==="PAGO"){
    const formasPermitidas={
      DINHEIRO:"Dinheiro",
      PIX:"Pix",
      TRANSFERENCIA:"Transferência",
      OUTRO:"Outro"
    };
    const forma=formasPermitidas[formaRaw];
    if(!forma) return resposta({sucesso:false,mensagem:"Informe uma forma válida de recebimento: dinheiro, Pix, transferência ou outro."},400);

    if(String(inscricao.payment_status||"").toUpperCase()==="PAGO"){
      return resposta({sucesso:false,mensagem:"Esta inscrição já está marcada como paga."},409);
    }

    // O desvinculamento do checkout ocorre exclusivamente neste fluxo de
    // recebimento administrativo. A referência anterior é preservada em auditoria.
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS registration_manual_payment_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL,
        registration_id TEXT NOT NULL,
        registration_number TEXT,
        previous_order_nsu TEXT,
        previous_checkout_url TEXT,
        payment_method TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `).run();

    const checkoutAnterior = {
      orderNsu: String(inscricao.order_nsu || "").trim(),
      checkoutUrl: String(inscricao.checkout_url || "").trim()
    };

    const atualizado=await env.DB.prepare(`
      UPDATE registrations
      SET payment_status='PAGO',
          registration_status=CASE
            WHEN email IS NOT NULL AND trim(email)<>''
              AND birth_date IS NOT NULL AND sex IS NOT NULL
              AND phone IS NOT NULL AND state IS NOT NULL AND city IS NOT NULL
            THEN 'CONFIRMADO' ELSE 'PENDENTE' END,
          payment_method=?, payment_date=CURRENT_TIMESTAMP,
          transaction_nsu=NULL,
          order_nsu=NULL, checkout_url=NULL,
          updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND event_id=? AND UPPER(COALESCE(payment_status,''))<>'PAGO'
        AND COALESCE(order_nsu,'')=? AND COALESCE(checkout_url,'')=?
    `).bind(forma+" (administrativo)",inscricao.id,evento,checkoutAnterior.orderNsu,checkoutAnterior.checkoutUrl).run();

    if(Number(atualizado?.meta?.changes||0)!==1){
      return resposta({sucesso:false,mensagem:"Não foi possível registrar o pagamento. A inscrição pode ter sido atualizada por outra operação; atualize os dados e tente novamente."},409);
    }

    if (checkoutAnterior.orderNsu || checkoutAnterior.checkoutUrl) {
      try {
        await env.DB.prepare(`
          INSERT INTO registration_manual_payment_audit
            (event_id,registration_id,registration_number,previous_order_nsu,previous_checkout_url,payment_method)
          VALUES (?,?,?,?,?,?)
        `).bind(evento,String(inscricao.id),String(inscricao.registration_number||""),checkoutAnterior.orderNsu||null,checkoutAnterior.checkoutUrl||null,forma+" (administrativo)").run();
      } catch (auditError) {
        console.error("FALHA AO AUDITAR DESVINCULAMENTO DE CHECKOUT:",auditError?.message||String(auditError));
      }
    }

    // No pagamento integral de uma dupla, o atleta com valor zero é coberto
    // pelo recebimento do atleta pagante, seguindo a regra da InfinitePay.
    if(inscricao.pair_id){
      const parceiro=await env.DB.prepare(`
        SELECT id,amount_cents,payment_status
        FROM registrations
        WHERE event_id=? AND pair_id=? AND id<>?
        LIMIT 1
      `).bind(evento,inscricao.pair_id,inscricao.id).first();

      if(parceiro && Number(parceiro.amount_cents||0)===0 && String(parceiro.payment_status||"").toUpperCase()!=="PAGO"){
        await env.DB.prepare(`
          UPDATE registrations
          SET payment_status='PAGO',
              registration_status=CASE
                WHEN email IS NOT NULL AND trim(email)<>''
                  AND birth_date IS NOT NULL AND sex IS NOT NULL
                  AND phone IS NOT NULL AND state IS NOT NULL AND city IS NOT NULL
                THEN 'CONFIRMADO' ELSE 'PENDENTE' END,
              payment_method=?, payment_date=CURRENT_TIMESTAMP,
              transaction_nsu=NULL, updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND event_id=? AND pair_id=? AND amount_cents=0
            AND UPPER(COALESCE(payment_status,''))<>'PAGO'
        `).bind(forma+" (administrativo)",parceiro.id,evento,inscricao.pair_id).run();
      }
    }

    return resposta({sucesso:true,dados:{
      atualizado:true,
      numeroInscricao:inscricao.registration_number,
      pagamento:"PAGO",
      statusInscricao:"CONFIRMADO",
      formaPagamento:forma,
      origem:"ADMINISTRATIVO"
    }});
  }

  await env.DB.prepare(`
    UPDATE registrations
    SET payment_status=?,updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND event_id=?
  `).bind(pagamento,inscricao.id,evento).run();

  return resposta({sucesso:true,dados:{
    atualizado:true,
    numeroInscricao:inscricao.registration_number,
    pagamento
  }});
}
async function obterArquivoDocumentoInscricao(request, env) {
  const url = new URL(request.url);
  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1] || "";
  const fileId = url.searchParams.get("fileId") || "";
  const evento = String(url.searchParams.get("evento") || "").trim().toUpperCase();
  const admin = await validarSessao(token, env);
  if(!admin) return resposta({sucesso:false,mensagem:"Sessão inválida ou expirada."},401);
  if(!fileId||!evento) return resposta({sucesso:false,mensagem:"Documento inválido."},400);
  if(!(await acessoEventoPermitido(admin,evento,env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento."},403);
  const vinculo=await env.DB.prepare(`
    SELECT d.object_key,r.registration_number,r.cpf FROM registration_documents d
    INNER JOIN registrations r ON r.id=d.registration_id
    WHERE d.object_key=? AND r.event_id=? LIMIT 1
  `).bind("drive:"+fileId,evento).first();
  if(!vinculo) return resposta({sucesso:false,mensagem:"Documento não encontrado ou sem permissão."},404);
  try {
    const dados=await chamarGasArquivoInscricao(env,{action:"getRegistrationFileWorker",evento,numero:vinculo.registration_number,cpf:vinculo.cpf||"",fileId});
    if(!dados.base64) return resposta({sucesso:false,mensagem:"O arquivo não foi localizado na pasta desta inscrição."},404);
    const binary=atob(dados.base64),bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    const mime=String(dados.mimeType||"application/octet-stream").toLowerCase(),inline=mime==="application/pdf"||mime.startsWith("image/");
    const nome=String(dados.nome||"documento").replace(/[\r\n"\\]/g,"_");
    const headers=new Headers(CORS_HEADERS);
    headers.set("Content-Type",mime);
    headers.set("Content-Disposition",`${inline?"inline":"attachment"}; filename="${nome}"; filename*=UTF-8''${encodeURIComponent(nome)}`);
    headers.set("Cache-Control","private, no-store, max-age=0");
    headers.set("X-Content-Type-Options","nosniff");
    return new Response(bytes,{status:200,headers});
  } catch(error) {
    console.error("ERRO AO OBTER DOCUMENTO DA INSCRIÇÃO:",error?.message||String(error));
    return resposta({sucesso:false,mensagem:error?.message||"Falha ao carregar o documento do Google Drive."},502);
  }
}


async function chamarGasPercurso(env, payload) {
  if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) throw new Error("Integração segura com Google Drive não configurada no Worker.");
  const upstream = await fetch(env.GAS_WEBAPP_URL,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify({...payload,internalSecret:env.GAS_UPLOAD_SECRET}),redirect:"follow"});
  const raw=await upstream.text(); let result;
  try { result=JSON.parse(raw); } catch (_) { throw new Error("O Google Apps Script retornou uma resposta inválida."); }
  if(!upstream.ok||!result.sucesso) throw new Error(result.mensagem||"Não foi possível concluir a operação no Google Drive.");
  return result.dados||{};
}

async function gerenciarArquivoGpxPercurso(request, env) {
  const body=await request.json().catch(()=>({}));
  const admin=await validarSessao(body.token,env);
  if(!admin) return resposta({sucesso:false,mensagem:"Sessão inválida ou expirada."},401);
  const evento=String(body.evento||"").trim().toUpperCase(), routeId=String(body.routeId||"").trim();
  const action=String(body.action||"upload").trim().toLowerCase();
  if(!evento||!routeId) return resposta({sucesso:false,mensagem:"Evento e percurso são obrigatórios."},400);
  if(!(await acessoEventoPermitido(admin,evento,env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento."},403);
  const route=await env.DB.prepare("SELECT id,event_id,name,gpx_object_key,gpx_file_name FROM routes WHERE id=? AND event_id=? LIMIT 1").bind(routeId,evento).first();
  if(!route) return resposta({sucesso:false,mensagem:"Percurso não encontrado para o evento selecionado."},404);
  try {
    if(action==="remove"||action==="remover"){
      const oldRef=String(route.gpx_object_key||"");
      await env.DB.prepare("UPDATE routes SET gpx_object_key=NULL,gpx_file_name=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=?").bind(routeId,evento).run();
      if(oldRef.startsWith("drive:")) {
        try { await chamarGasPercurso(env,{action:"deleteRouteGpxWorker",fileId:oldRef.slice(6),eventId:evento,routeId}); }
        catch(err){ console.error("Não foi possível remover o GPX antigo do Drive:",err?.message||String(err)); }
      }
      return resposta({sucesso:true,mensagem:"Arquivo GPX removido do percurso.",dados:{routeId}});
    }
    if(action!=="upload"&&action!=="replace") return resposta({sucesso:false,mensagem:"Ação de arquivo GPX inválida."},400);
    const fileName=String(body.fileName||"").trim(), base64=String(body.fileBase64||"").trim();
    if(!/\.gpx$/i.test(fileName)||fileName.length>180) return resposta({sucesso:false,mensagem:"Selecione um arquivo com extensão .gpx."},400);
    if(!base64||base64.length>7*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return resposta({sucesso:false,mensagem:"Arquivo vazio, inválido ou maior que 5 MB."},400);
    let binary; try{binary=atob(base64);}catch(_){return resposta({sucesso:false,mensagem:"O conteúdo Base64 do arquivo é inválido."},400);}
    if(!binary.length||binary.length>5*1024*1024) return resposta({sucesso:false,mensagem:"O arquivo GPX deve ter no máximo 5 MB."},400);
    let xml; try{xml=new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(binary,c=>c.charCodeAt(0)));}catch(_){return resposta({sucesso:false,mensagem:"O GPX precisa estar codificado em UTF-8."},400);}
    if(/<!DOCTYPE|<!ENTITY/i.test(xml)||!/<(?:[\w.-]+:)?gpx\b/i.test(xml)||!/<\/(?:[\w.-]+:)?gpx\s*>/i.test(xml)) return resposta({sucesso:false,mensagem:"O arquivo não parece ser um GPX/XML válido."},400);
    const uploaded=await chamarGasPercurso(env,{action:"uploadRouteGpxWorker",eventId:evento,routeId,fileName,mimeType:"application/gpx+xml",fileBase64:base64});
    if(!uploaded.fileId) throw new Error("O Google Drive não retornou o identificador do arquivo.");
    const oldRef=String(route.gpx_object_key||"");
    await env.DB.prepare("UPDATE routes SET gpx_object_key=?,gpx_file_name=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=?").bind("drive:"+uploaded.fileId,String(uploaded.nome||fileName),routeId,evento).run();
    if(oldRef.startsWith("drive:")&&oldRef.slice(6)!==uploaded.fileId){
      try{await chamarGasPercurso(env,{action:"deleteRouteGpxWorker",fileId:oldRef.slice(6),eventId:evento,routeId});}
      catch(err){console.error("GPX anterior permaneceu no Drive após substituição:",err?.message||String(err));}
    }
    return resposta({sucesso:true,mensagem:"Arquivo GPX enviado com sucesso.",dados:{routeId,nomeArquivo:uploaded.nome||fileName}});
  }catch(error){
    console.error("ERRO AO GERENCIAR GPX DO PERCURSO:",error?.message||String(error));
    return resposta({sucesso:false,mensagem:error?.message||"Não foi possível salvar o arquivo GPX."},502);
  }
}

async function baixarGpxPercurso(request, env) {
  const url=new URL(request.url), evento=String(url.searchParams.get("evento")||"").trim().toUpperCase();
  const routeId=decodeURIComponent(url.pathname.split("/")[3]||"").trim();
  if(!evento||!routeId) return resposta({sucesso:false,mensagem:"Evento ou percurso não informado."},400);
  const route=await env.DB.prepare("SELECT r.id,r.event_id,r.name,r.gpx_object_key,r.gpx_file_name FROM routes r INNER JOIN events e ON e.id=r.event_id WHERE r.id=? AND r.event_id=? AND r.active=1 AND e.active=1 LIMIT 1").bind(routeId,evento).first();
  if(!route||!String(route.gpx_object_key||"").startsWith("drive:")) return resposta({sucesso:false,mensagem:"Arquivo GPX não encontrado para este percurso."},404);
  try{
    const dados=await chamarGasPercurso(env,{action:"getRouteGpxWorker",fileId:String(route.gpx_object_key).slice(6),eventId:evento,routeId});
    if(!dados.base64) return resposta({sucesso:false,mensagem:"O arquivo GPX não foi localizado no Google Drive."},404);
    const binary=atob(dados.base64),bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    const nome=String(dados.nome||route.gpx_file_name||"percurso.gpx").replace(/[\r\n"\\]/g,"_");
    const headers=new Headers(CORS_HEADERS);
    headers.set("Content-Type","application/gpx+xml; charset=utf-8");
    headers.set("Content-Length",String(bytes.length));
    headers.set("Content-Disposition", "attachment; filename=" + JSON.stringify(nome));
    headers.set("Cache-Control","private, no-store, max-age=0");
    headers.set("X-Content-Type-Options","nosniff");
    return new Response(bytes,{status:200,headers});
  }catch(error){
    console.error("ERRO AO BAIXAR GPX:",error?.message||String(error));
    return resposta({sucesso:false,mensagem:"Não foi possível disponibilizar o arquivo GPX."},502);
  }
}

async function gerenciarCatalogo(request, env) {
  await garantirColunaIdadeMinimaCategorias(env);
  const body = await request.json();
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);

  const acao = String(body.action || "").trim();
  const evento = String(body.evento || "").trim().toUpperCase();
  if (!evento || evento.length > 100) return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);

  const eventoExiste = await env.DB.prepare("SELECT id FROM events WHERE id = ? LIMIT 1").bind(evento).first();
  if (!eventoExiste) return resposta({ sucesso: false, mensagem: "Evento não encontrado." }, 404);

  try {
    if (acao === "adminPercursos" || acao === "listarPercursos") {
      const result = await env.DB.prepare("SELECT id,name,distance_km,elevation_m,description,map_url,image_url,gpx_object_key,gpx_file_name,active,sort_order,created_at,updated_at FROM routes WHERE event_id=? ORDER BY sort_order,name COLLATE NOCASE").bind(evento).all();
      const percursos = (result.results || []).map(x => ({ id:x.id,nome:x.name,distanciaKm:x.distance_km == null ? null : Number(x.distance_km),altimetriaM:x.elevation_m == null ? null : Number(x.elevation_m),descricao:x.description || "",mapaUrl:x.map_url || "",imagemUrl:x.image_url || "",possuiGpx:Boolean(x.gpx_object_key),nomeArquivoGpx:x.gpx_file_name || "",ativo:Number(x.active)===1,ordem:Number(x.sort_order||0),criadoEm:x.created_at||"",atualizadoEm:x.updated_at||"",evento }));
      return resposta({ sucesso:true,dados:{evento,percursos} });
    }

    if (acao === "criarPercurso" || acao === "editarPercurso") {
      const id=String(body.id||"").trim(), nome=String(body.nome||"").trim();
      const distancia=body.distanciaKm===""||body.distanciaKm==null?null:Number(body.distanciaKm);
      const altimetria=body.altimetriaM===""||body.altimetriaM==null?null:Number(body.altimetriaM);
      const descricao=String(body.descricao||"").trim(), mapaUrl=String(body.mapaUrl||"").trim(), imagemUrl=String(body.imagemUrl||"").trim();
      const ordem=Number.isFinite(Number(body.ordem))?Math.trunc(Number(body.ordem)):0;
      if(!nome) return resposta({sucesso:false,mensagem:"Informe o nome do percurso."},400);
      if(distancia!==null&&(!Number.isFinite(distancia)||distancia<=0||distancia>1000)) return resposta({sucesso:false,mensagem:"Informe uma distância válida em quilômetros."},400);
      if(altimetria!==null&&(!Number.isInteger(altimetria)||altimetria<0||altimetria>30000)) return resposta({sucesso:false,mensagem:"Informe uma altimetria válida em metros."},400);
      for(const link of [mapaUrl,imagemUrl]) if(link&&(!/^https:\/\//i.test(link)||link.length>2000)) return resposta({sucesso:false,mensagem:"Os links devem utilizar HTTPS e ser válidos."},400);
      const duplicado=await env.DB.prepare("SELECT id FROM routes WHERE event_id=? AND lower(name)=lower(?) AND (?='' OR id<>?) LIMIT 1").bind(evento,nome,id,id).first();
      if(duplicado) return resposta({sucesso:false,mensagem:"Já existe um percurso com este nome neste evento."},409);
      if(acao==="criarPercurso"){
        const novoId=`ROT-${crypto.randomUUID().slice(0,8).toUpperCase()}`;
        await env.DB.prepare("INSERT INTO routes (id,event_id,name,distance_km,elevation_m,description,map_url,image_url,active,sort_order) VALUES (?,?,?,?,?,?,?,?,1,?)").bind(novoId,evento,nome,distancia,altimetria,descricao,mapaUrl,imagemUrl,ordem).run();
        // Inicializa o novo percurso com os valores padrão atuais de cada lote.
        // O organizador pode personalizar a tabela por percurso ao editar o lote.
        const lotesExistentes = await env.DB.prepare("SELECT id,general_amount_cents,local_amount_cents,double_amount_cents,amount_cents FROM batches WHERE event_id=?").bind(evento).all();
        for (const lote of (lotesExistentes.results || [])) {
          await env.DB.prepare(`
            INSERT OR IGNORE INTO batch_route_prices
              (batch_id,route_id,event_id,general_amount_cents,local_amount_cents,double_amount_cents)
            VALUES (?,?,?,?,?,?)
          `).bind(
            lote.id,novoId,evento,
            Number(lote.general_amount_cents ?? lote.amount_cents ?? 0),
            Number(lote.local_amount_cents ?? lote.general_amount_cents ?? lote.amount_cents ?? 0),
            Number(lote.double_amount_cents ?? lote.general_amount_cents ?? lote.amount_cents ?? 0)
          ).run();
        }
        return resposta({sucesso:true,dados:{criado:true,id:novoId,evento}});
      }
      if(!id) return resposta({sucesso:false,mensagem:"Percurso não informado."},400);
      const percursoAtual = await env.DB.prepare(
        "SELECT id, name, distance_km, elevation_m FROM routes WHERE id=? AND event_id=? LIMIT 1"
      ).bind(id, evento).first();
      if (!percursoAtual) return resposta({sucesso:false,mensagem:"Percurso não encontrado para o evento selecionado."},404);
      const usoPercurso = await env.DB.prepare(`
        SELECT COUNT(*) AS total
        FROM registrations r
        INNER JOIN categories c ON c.id = r.category_id AND c.event_id = r.event_id
        WHERE r.event_id=? AND c.route_id=?
      `).bind(evento, id).first();
      const percursoJaUtilizado = Number(usoPercurso?.total || 0) > 0;
      const alteracaoHistorica =
        String(percursoAtual.name || "") !== nome ||
        (percursoAtual.distance_km == null ? null : Number(percursoAtual.distance_km)) !== distancia ||
        (percursoAtual.elevation_m == null ? null : Number(percursoAtual.elevation_m)) !== altimetria;
      if (percursoJaUtilizado && alteracaoHistorica) {
        return resposta({
          sucesso: false,
          mensagem: "Este percurso já está vinculado a inscrições. Nome, distância e altimetria não podem ser alterados para preservar o histórico. Mapa, imagem e descrição continuam editáveis."
        }, 409);
      }
      const atualizado=await env.DB.prepare("UPDATE routes SET name=?,distance_km=?,elevation_m=?,description=?,map_url=?,image_url=?,sort_order=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=?").bind(nome,distancia,altimetria,descricao,mapaUrl,imagemUrl,ordem,id,evento).run();
      if(!atualizado.meta?.changes) return resposta({sucesso:false,mensagem:"Percurso não encontrado para o evento selecionado."},404);
      return resposta({sucesso:true,dados:{atualizado:true,id,evento}});
    }

    if(acao==="alterarStatusPercurso"){
      const id=String(body.id||"").trim(); if(!id) return resposta({sucesso:false,mensagem:"Percurso não informado."},400);
      const ativo=catalogoAtivo(body.ativo)?1:0;
      if (!ativo) {
        const vinculos = await env.DB.prepare("SELECT COUNT(*) AS total FROM categories WHERE event_id=? AND route_id=? AND active=1").bind(evento,id).first();
        if (Number(vinculos?.total || 0) > 0) return resposta({sucesso:false,mensagem:"Este percurso está associado a categorias ativas. Altere primeiro o percurso dessas categorias para poder desativá-lo."},409);
      }
      const atualizado=await env.DB.prepare("UPDATE routes SET active=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=?").bind(ativo,id,evento).run();
      if(!atualizado.meta?.changes) return resposta({sucesso:false,mensagem:"Percurso não encontrado para o evento selecionado."},404);
      return resposta({sucesso:true,dados:{atualizado:true,id,ativo:ativo===1,evento}});
    }
    if (acao === "adminCategorias" || acao === "listarCategorias") {
      const result = await env.DB.prepare(`
        SELECT id, name, min_age, max_age, required_documents, is_local, participation_type, composition, route_id, active, created_at
        FROM categories WHERE event_id = ? ORDER BY name COLLATE NOCASE
      `).bind(evento).all();
      const categorias = (result.results || []).map(x => ({
        id: x.id, nome: x.name, idadeMinima: x.min_age == null ? null : Number(x.min_age), idadeMaxima: x.max_age == null ? null : Number(x.max_age),
        ativo: Number(x.active) === 1, local: Number(x.is_local) === 1,
        tipoParticipacao: x.participation_type || "INDIVIDUAL", composicao: x.composition || "LIVRE", percursoId: x.route_id || "",
        criadoEm: x.created_at || "", evento,
        documentosObrigatorios: documentosCategoria(x.required_documents)
      }));
      return resposta({ sucesso: true, dados: { evento, categorias } });
    }

    if (acao === "lotes") {
      const [result, percursosResult] = await Promise.all([
        env.DB.prepare(`
          SELECT id, name, start_date, end_date, amount_cents,
                 general_amount_cents, local_amount_cents, double_amount_cents, active, created_at
          FROM batches WHERE event_id = ? ORDER BY start_date, created_at
        `).bind(evento).all(),
        env.DB.prepare(`
          SELECT id, name FROM routes
          WHERE event_id = ? AND active = 1
          ORDER BY sort_order, name COLLATE NOCASE
        `).bind(evento).all()
      ]);
      const percursos = percursosResult.results || [];
      const lotes = [];
      for (const x of (result.results || [])) {
        const precosResult = await env.DB.prepare(`
          SELECT route_id, general_amount_cents, local_amount_cents, double_amount_cents
          FROM batch_route_prices WHERE batch_id = ? AND event_id = ?
        `).bind(x.id, evento).all();
        const porPercurso = new Map((precosResult.results || []).map(p => [p.route_id, p]));
        const precosPercurso = percursos.map(r => {
          const p = porPercurso.get(r.id);
          return {
            percursoId: r.id, percursoNome: r.name,
            geral: Number(p?.general_amount_cents ?? x.general_amount_cents ?? x.amount_cents ?? 0) / 100,
            local: Number(p?.local_amount_cents ?? x.local_amount_cents ?? x.general_amount_cents ?? x.amount_cents ?? 0) / 100,
            dupla: Number(p?.double_amount_cents ?? x.double_amount_cents ?? x.general_amount_cents ?? x.amount_cents ?? 0) / 100
          };
        });
        lotes.push({
          id: x.id, nome: x.name, dataInicio: x.start_date || "", dataFim: x.end_date || "",
          valor: Number(x.general_amount_cents ?? x.amount_cents ?? 0) / 100,
          valorGeral: Number(x.general_amount_cents ?? x.amount_cents ?? 0) / 100,
          valorLocal: Number(x.local_amount_cents ?? x.general_amount_cents ?? x.amount_cents ?? 0) / 100,
          valorDupla: Number(x.double_amount_cents ?? x.general_amount_cents ?? x.amount_cents ?? 0) / 100,
          precosPercurso, ativo: Number(x.active) === 1,
          criadoEm: x.created_at || "", evento
        });
      }
      return resposta({ sucesso: true, dados: { evento, lotes, percursos: percursos.map(r => ({id:r.id,nome:r.name})) } });
    }

    if (acao === "criarCategoria" || acao === "editarCategoria") {
      const nome = String(body.nome || "").trim();
      const id = String(body.id || "").trim();
      const idadeMinimaRaw = body.idadeMinima;
      const idadeMinima = idadeMinimaRaw === "" || idadeMinimaRaw == null ? null : Number(idadeMinimaRaw);
      const idadeRaw = body.idadeMaxima;
      const idade = idadeRaw === "" || idadeRaw == null ? null : Number(idadeRaw);
      const local = body.local === true || Number(body.local) === 1;
      const tipoParticipacao = String(body.tipoParticipacao || "INDIVIDUAL").toUpperCase();
      const composicao = String(body.composicao || "LIVRE").toUpperCase();
      const composicoesValidas = tipoParticipacao === "DUPLA" ? ["MASCULINA", "FEMININA", "MISTA"] : ["LIVRE", "MASCULINA", "FEMININA"];
      if (!["INDIVIDUAL", "DUPLA"].includes(tipoParticipacao) || !composicoesValidas.includes(composicao)) {
        return resposta({ sucesso: false, mensagem: "Tipo de participação ou composição inválida." }, 400);
      }
      const percursoId = String(body.percursoId || "").trim();
      if (percursoId) {
        const percurso = await env.DB.prepare("SELECT id FROM routes WHERE id=? AND event_id=? AND active=1 LIMIT 1").bind(percursoId,evento).first();
        if (!percurso) return resposta({ sucesso:false,mensagem:"O percurso selecionado não existe, está inativo ou pertence a outro evento." },400);
      }
      const docs = documentosCategoria(body.documentosObrigatorios);
      if (local && !docs.includes("COMPROVANTE_RESIDENCIA")) docs.push("COMPROVANTE_RESIDENCIA");
      if (!nome) return resposta({ sucesso: false, mensagem: "Informe o nome da categoria." }, 400);
      if (idadeMinima !== null && (!Number.isInteger(idadeMinima) || idadeMinima < 0 || idadeMinima > 120)) return resposta({ sucesso: false, mensagem: "Informe uma idade mínima válida." }, 400);
      if (idade !== null && (!Number.isInteger(idade) || idade <= 0 || idade > 120)) return resposta({ sucesso: false, mensagem: "Informe uma idade máxima válida." }, 400);
      if (idadeMinima !== null && idade !== null && idadeMinima > idade) return resposta({ sucesso: false, mensagem: "A idade mínima não pode ser maior que a idade máxima." }, 400);
      const duplicada = await env.DB.prepare(`
        SELECT id FROM categories WHERE event_id = ? AND lower(name) = lower(?) AND (? = '' OR id <> ?) LIMIT 1
      `).bind(evento, nome, id, id).first();
      if (duplicada) return resposta({ sucesso: false, mensagem: "Já existe uma categoria com este nome neste evento." }, 409);
      if (acao === "criarCategoria") {
        const novoId = `CAT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        await env.DB.prepare(`INSERT INTO categories (id,event_id,name,min_age,max_age,required_documents,is_local,participation_type,composition,route_id,active) VALUES (?,?,?,?,?,?,?,?,?,?,1)`)
          .bind(novoId, evento, nome, idadeMinima, idade, JSON.stringify(docs), local ? 1 : 0, tipoParticipacao, composicao, percursoId || null).run();
        return resposta({ sucesso: true, dados: { criado: true, id: novoId, nome, idadeMinima, idadeMaxima: idade, local, tipoParticipacao, composicao, ativo: true, evento, documentosObrigatorios: docs } });
      }
      if (!id) return resposta({ sucesso: false, mensagem: "Categoria não informada." }, 400);
      const categoriaAtual = await env.DB.prepare(
        "SELECT id, route_id, participation_type, composition FROM categories WHERE id=? AND event_id=? LIMIT 1"
      ).bind(id, evento).first();
      if (!categoriaAtual) return resposta({ sucesso: false, mensagem: "Categoria não encontrada para o evento selecionado." }, 404);
      const inscricoesVinculadas = await env.DB.prepare(
        "SELECT COUNT(*) AS total FROM registrations WHERE event_id=? AND category_id=?"
      ).bind(evento, id).first();
      const categoriaJaUtilizada = Number(inscricoesVinculadas?.total || 0) > 0;
      const alteracaoEstrutural =
        String(categoriaAtual.route_id || "") !== String(percursoId || "") ||
        String(categoriaAtual.participation_type || "INDIVIDUAL").toUpperCase() !== tipoParticipacao ||
        String(categoriaAtual.composition || "LIVRE").toUpperCase() !== composicao;
      if (categoriaJaUtilizada && alteracaoEstrutural) {
        return resposta({
          sucesso: false,
          mensagem: "Esta categoria já possui inscrições. Não é possível alterar seu percurso, tipo de participação ou composição. Crie uma nova categoria para essa configuração."
        }, 409);
      }
      const result = await env.DB.prepare(`UPDATE categories SET name=?, min_age=?, max_age=?, required_documents=?, is_local=?, participation_type=?, composition=?, route_id=? WHERE id=? AND event_id=?`)
        .bind(nome, idadeMinima, idade, JSON.stringify(docs), local ? 1 : 0, tipoParticipacao, composicao, percursoId || null, id, evento).run();
      if (!result.meta?.changes) return resposta({ sucesso: false, mensagem: "Categoria não encontrada para o evento selecionado." }, 404);
      return resposta({ sucesso: true, dados: { atualizado: true, id, nome, idadeMinima, idadeMaxima: idade, local, tipoParticipacao, composicao, evento, documentosObrigatorios: docs } });
    }

    if (acao === "alterarStatusCategoria" || acao === "alterarStatusLote") {
      const tabela = acao === "alterarStatusCategoria" ? "categories" : "batches";
      const id = String(body.id || "").trim();
      if (!id) return resposta({ sucesso: false, mensagem: "Registro não informado." }, 400);
      const ativo = catalogoAtivo(body.ativo) ? 1 : 0;
      const result = await env.DB.prepare(`UPDATE ${tabela} SET active=? WHERE id=? AND event_id=?`).bind(ativo, id, evento).run();
      if (!result.meta?.changes) return resposta({ sucesso: false, mensagem: "Registro não encontrado para o evento selecionado." }, 404);
      return resposta({ sucesso: true, dados: { atualizado: true, id, ativo: ativo === 1, evento } });
    }

    if (acao === "excluirCategoria" || acao === "excluirLote") {
      const tabela = acao === "excluirCategoria" ? "categories" : "batches";
      const id = String(body.id || "").trim();
      if (!id) return resposta({ sucesso: false, mensagem: "Registro não informado." }, 400);
      const result = await env.DB.prepare(`DELETE FROM ${tabela} WHERE id=? AND event_id=?`).bind(id, evento).run();
      if (!result.meta?.changes) return resposta({ sucesso: false, mensagem: "Registro não encontrado para o evento selecionado." }, 404);
      return resposta({ sucesso: true, dados: { excluido: true, id, evento } });
    }

    if (acao === "criarLote" || acao === "editarLote") {
      const nome = String(body.nome || "").trim();
      const id = String(body.id || "").trim();
      const inicio = dataCatalogo(body.dataInicio);
      const fim = dataCatalogo(body.dataFim);
      // Valores legados continuam servindo às categorias ainda sem percurso associado.
      const valorGeral = Number(body.valorGeral ?? body.valor);
      const valorLocal = Number(body.valorLocal ?? body.valorGeral ?? body.valor);
      const valorDupla = Number(body.valorDupla ?? body.valorGeral ?? body.valor);
      if (!nome) return resposta({ sucesso: false, mensagem: "Informe o nome do lote." }, 400);
      if (!inicio || !fim) return resposta({ sucesso: false, mensagem: "Informe a vigência do lote." }, 400);
      if (inicio > fim) return resposta({ sucesso: false, mensagem: "A data inicial não pode ser maior que a data final." }, 400);
      if (!Number.isFinite(valorGeral) || valorGeral < 0 || !Number.isFinite(valorLocal) || valorLocal < 0 || !Number.isFinite(valorDupla) || valorDupla < 0) {
        return resposta({ sucesso: false, mensagem: "Os valores padrão não podem ser negativos." }, 400);
      }
      const categoriasSemPercurso = await env.DB.prepare("SELECT COUNT(*) AS total FROM categories WHERE event_id=? AND active=1 AND (route_id IS NULL OR route_id='')").bind(evento).first();
      if (Number(categoriasSemPercurso?.total || 0) > 0 && (valorGeral <= 0 || valorLocal <= 0 || valorDupla <= 0)) {
        return resposta({ sucesso:false,mensagem:"Informe os valores padrão para as categorias ativas que ainda não possuem percurso associado." },400);
      }
      const rotasResult = await env.DB.prepare("SELECT id FROM routes WHERE event_id=? AND active=1").bind(evento).all();
      const rotasAtivas = rotasResult.results || [];
      const precosRecebidos = Array.isArray(body.precosPercurso) ? body.precosPercurso : [];
      const precosPorId = new Map();
      for (const item of precosRecebidos) {
        const percursoId = String(item.percursoId || "").trim();
        const geral = Number(item.geral), local = Number(item.local), dupla = Number(item.dupla);
        if (!percursoId || precosPorId.has(percursoId) ||
            !Number.isFinite(geral) || geral <= 0 ||
            !Number.isFinite(local) || local <= 0 ||
            !Number.isFinite(dupla) || dupla <= 0) {
          return resposta({ sucesso:false,mensagem:"Preencha os três preços de cada percurso com valores maiores que zero." },400);
        }
        precosPorId.set(percursoId, {
          geral: Math.round(geral * 100), local: Math.round(local * 100), dupla: Math.round(dupla * 100)
        });
      }
      if (precosPorId.size !== rotasAtivas.length || rotasAtivas.some(r => !precosPorId.has(r.id)) ||
          [...precosPorId.keys()].some(routeId => !rotasAtivas.some(r => r.id === routeId))) {
        return resposta({ sucesso:false,mensagem:"A tabela de preços precisa conter todos os percursos ativos deste evento." },400);
      }

      const geralCentavos = Math.round(valorGeral * 100);
      const localCentavos = Math.round(valorLocal * 100);
      const duplaCentavos = Math.round(valorDupla * 100);
      let loteId = id;
      if (acao === "criarLote") {
        loteId = `LOTE-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        await env.DB.prepare(`INSERT INTO batches (id,event_id,name,start_date,end_date,amount_cents,general_amount_cents,local_amount_cents,double_amount_cents,active) VALUES (?,?,?,?,?,?,?,?,?,1)`)
          .bind(loteId, evento, nome, inicio, fim, geralCentavos, geralCentavos, localCentavos, duplaCentavos).run();
      } else {
        if (!id) return resposta({ sucesso: false, mensagem: "Lote não informado." }, 400);
        const result = await env.DB.prepare(`UPDATE batches SET name=?, start_date=?, end_date=?, amount_cents=?, general_amount_cents=?, local_amount_cents=?, double_amount_cents=? WHERE id=? AND event_id=?`)
          .bind(nome, inicio, fim, geralCentavos, geralCentavos, localCentavos, duplaCentavos, id, evento).run();
        if (!result.meta?.changes) return resposta({ sucesso: false, mensagem: "Lote não encontrado para o evento selecionado." }, 404);
      }

      for (const rota of rotasAtivas) {
        const p = precosPorId.get(rota.id);
        await env.DB.prepare(`
          INSERT INTO batch_route_prices (batch_id,route_id,event_id,general_amount_cents,local_amount_cents,double_amount_cents,updated_at)
          VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP)
          ON CONFLICT(batch_id,route_id) DO UPDATE SET
            event_id=excluded.event_id,
            general_amount_cents=excluded.general_amount_cents,
            local_amount_cents=excluded.local_amount_cents,
            double_amount_cents=excluded.double_amount_cents,
            updated_at=CURRENT_TIMESTAMP
        `).bind(loteId, rota.id, evento, p.geral, p.local, p.dupla).run();
      }
      return resposta({ sucesso:true, dados:{
        [acao === "criarLote" ? "criado" : "atualizado"]:true,
        id:loteId,nome,dataInicio:inicio,dataFim:fim,valor:valorGeral,
        valorGeral,valorLocal,valorDupla,precosPercurso:precosRecebidos,evento
      }});
    }

    return resposta({ sucesso: false, mensagem: "Ação de cadastro não reconhecida." }, 400);
  } catch (erro) {
    console.error("ERRO AO GERENCIAR CATEGORIAS/LOTES:", erro?.message || String(erro));
    const mensagem = String(erro?.message || "Erro ao salvar cadastro.");
    if (/FOREIGN KEY constraint failed/i.test(mensagem)) {
      return resposta({ sucesso: false, mensagem: "Não é possível excluir este registro porque ele está vinculado a inscrições." }, 409);
    }
    return resposta({ sucesso: false, mensagem }, 500);
  }
}




async function uploadAnexoDespesaViaDrive(env, body) {
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso:false, mensagem:"Sessão inválida ou expirada." },401);
  const evento = String(body.evento || "").trim().toUpperCase();
  const numero = Number(body.numero || 0);
  if (!evento || evento.length > 100 || !Number.isSafeInteger(numero) || numero < 1) {
    return resposta({sucesso:false,mensagem:"Despesa inválida."},400);
  }
  if (!(await acessoEventoPermitido(admin, evento, env))) {
    return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento ou ele está inativo."},403);
  }
  const despesa = await env.DB.prepare("SELECT expense_number FROM expenses WHERE event_id=? AND expense_number=? LIMIT 1").bind(evento, numero).first();
  if (!despesa) return resposta({sucesso:false,mensagem:"Despesa não encontrada."},404);
  if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) return resposta({ sucesso:false, mensagem:"Integração segura com Google Drive não configurada no Worker." },500);
  const payload = { action:"uploadAnexoDespesaWorker", internalSecret:env.GAS_UPLOAD_SECRET, evento, numero:despesa.expense_number, nome:body.nome, mimeType:body.mimeType, arquivoBase64:body.arquivoBase64 };
  try {
    const upstream = await fetch(env.GAS_WEBAPP_URL, { method:"POST", headers:{"Content-Type":"text/plain;charset=utf-8"}, body:JSON.stringify(payload), redirect:"follow" });
    const raw = await upstream.text();
    let result;
    try { result = JSON.parse(raw); } catch (_) { return resposta({sucesso:false,mensagem:"O Google Apps Script retornou uma resposta inválida."},502); }
    if (!upstream.ok || !result.sucesso) return resposta({sucesso:false,mensagem:result.mensagem||"Não foi possível enviar o arquivo ao Google Drive."},502);
    return resposta({sucesso:true,dados:result.dados});
  } catch (error) {
    console.error("ERRO NO PROXY DE UPLOAD DRIVE:",error?.message||String(error));
    return resposta({sucesso:false,mensagem:"Falha na comunicação com o Google Drive."},502);
  }
}

async function listarAnexosDespesaViaDrive(env, body) {
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso:false, mensagem:"Sessão inválida ou expirada." },401);
  const evento = String(body.evento || "").trim().toUpperCase();
  const numero = Number(body.numero || 0);
  if (!evento || evento.length > 100 || !Number.isSafeInteger(numero) || numero < 1) return resposta({sucesso:false,mensagem:"Despesa inválida."},400);
  if (!(await acessoEventoPermitido(admin, evento, env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento ou ele está inativo."},403);
  const despesa = await env.DB.prepare("SELECT id, expense_number FROM expenses WHERE event_id=? AND expense_number=? LIMIT 1").bind(evento, numero).first();
  if (!despesa) return resposta({sucesso:false,mensagem:"Despesa não encontrada."},404);
  if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) return resposta({sucesso:false,mensagem:"Integração segura com Google Drive não configurada no Worker."},500);
  try {
    const upstream = await fetch(env.GAS_WEBAPP_URL, { method:"POST", headers:{"Content-Type":"text/plain;charset=utf-8"}, body:JSON.stringify({action:"listExpenseAttachmentsWorker",internalSecret:env.GAS_UPLOAD_SECRET,evento,numero:despesa.expense_number}), redirect:"follow" });
    const raw = await upstream.text();
    let result;
    try { result = JSON.parse(raw); } catch (_) { return resposta({sucesso:false,mensagem:"O Google Apps Script retornou uma resposta inválida."},502); }
    if (!upstream.ok || !result.sucesso) return resposta({sucesso:false,mensagem:result.mensagem||"Não foi possível listar os anexos da despesa."},502);
    return resposta({sucesso:true,dados:result.dados||{anexos:[]}});
  } catch (error) {
    console.error("ERRO AO LISTAR ANEXOS DA DESPESA:",error?.message||String(error));
    return resposta({sucesso:false,mensagem:"Falha na comunicação com o Google Drive."},502);
  }
}

async function obterArquivoAnexoDespesa(request, env) {
  const body = await request.json();
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso:false, mensagem:"Sessão inválida ou expirada." },401);

  const fileId = String(body.fileId || "").trim();
  const evento = String(body.evento || "").trim().toUpperCase();
  if (!fileId || !evento || evento.length > 100) {
    return resposta({ sucesso:false, mensagem:"Comprovante inválido." },400);
  }
  if (!(await acessoEventoPermitido(admin, evento, env))) {
    return resposta({ sucesso:false, mensagem:"Você não possui acesso a este evento ou ele está inativo." },403);
  }

  // O Worker confirma que a despesa pertence ao evento; o Apps Script valida
  // que o fileId está fisicamente dentro da pasta exclusiva dessa despesa.
  const numero = Number(body.numero || 0);
  if (!Number.isSafeInteger(numero) || numero < 1) return resposta({sucesso:false,mensagem:"Despesa inválida."},400);
  const despesa = await env.DB.prepare("SELECT expense_number FROM expenses WHERE event_id=? AND expense_number=? LIMIT 1").bind(evento, numero).first();
  if (!despesa) return resposta({sucesso:false,mensagem:"Despesa não encontrada."},404);

  if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) {
    return resposta({ sucesso:false, mensagem:"Integração com Google Drive não configurada." },500);
  }

  try {
    const upstream = await fetch(env.GAS_WEBAPP_URL, {
      method:"POST",
      headers:{"Content-Type":"text/plain;charset=utf-8"},
      body:JSON.stringify({action:"getExpensePaymentAttachmentWorker", internalSecret:env.GAS_UPLOAD_SECRET, evento, numero:despesa.expense_number, fileId}),
      redirect:"follow"
    });
    const raw = await upstream.text();
    let result;
    try { result = JSON.parse(raw); } catch (_) {
      return resposta({sucesso:false,mensagem:"O Google Drive retornou uma resposta inválida."},502);
    }
    if (!upstream.ok || !result.sucesso || !result.dados?.base64) {
      return resposta({sucesso:false,mensagem:result.mensagem||"Não foi possível obter o comprovante."},502);
    }

    const dados = result.dados;
    const binary = atob(dados.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i=0; i<binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const mime = String(dados.mimeType || "application/octet-stream").toLowerCase();
    const inline = mime === "application/pdf" || mime.startsWith("image/");
    const nome = String(dados.nome || "comprovante").replace(/[\r\n"\\]/g, "_");
    const headers = new Headers(CORS_HEADERS);
    headers.set("Content-Type", mime);
    headers.set("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${nome}"; filename*=UTF-8''${encodeURIComponent(nome)}`);
    headers.set("Cache-Control", "private, no-store, max-age=0");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(bytes, {status:200, headers});
  } catch (error) {
    console.error("ERRO AO OBTER COMPROVANTE:", error?.message || String(error));
    return resposta({sucesso:false,mensagem:"Falha ao carregar o comprovante do Google Drive."},502);
  }
}

async function registrarPagamentoDespesa(env, body) {
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso:false, mensagem:"Sessão inválida ou expirada." },401);
  const evento=String(body.evento||"").trim().toUpperCase();
  const numero=Number(body.numero);
  const valor=Number(body.valor);
  const data=String(body.dataPagamento||"").trim();
  const forma=String(body.formaPagamento||"").trim();
  const observacao=String(body.observacaoPagamento||"").trim();
  if (!evento || evento.length > 100 || !Number.isInteger(numero) || numero<1) return resposta({sucesso:false,mensagem:"Despesa inválida."},400);
  if (!(await acessoEventoPermitido(admin, evento, env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento ou ele está inativo."},403);
  if (!Number.isFinite(valor)||valor<=0||valor>999999999) return resposta({sucesso:false,mensagem:"Informe um valor válido para a parcela."},400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !forma) return resposta({sucesso:false,mensagem:"Informe a data e a forma de pagamento."},400);
  try {
    const despesa=await env.DB.prepare(`SELECT id,amount_cents,status FROM expenses WHERE event_id=? AND expense_number=?`).bind(evento,numero).first();
    if(!despesa) return resposta({sucesso:false,mensagem:"Despesa não encontrada."},404);
    const soma=await env.DB.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS total FROM expense_payments WHERE expense_id=?`).bind(despesa.id).first();
    const legado=String(despesa.status||"").toUpperCase()==="PAGO" && Number(soma.total||0)===0 ? Number(despesa.amount_cents||0) : 0;
    const pago=Number(soma.total||0)+legado;
    const parcela=Math.round(valor*100);
    const saldo=Number(despesa.amount_cents||0)-pago;
    if(parcela>saldo) return resposta({sucesso:false,mensagem:`O valor excede o saldo restante de R$ ${(Math.max(0,saldo)/100).toFixed(2).replace(".",",")}.`},400);
    const id=crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO expense_payments (id,expense_id,amount_cents,payment_date,payment_method,observation,created_by) VALUES (?,?,?,?,?,?,?)`).bind(id,despesa.id,parcela,data,forma,observacao,admin.id||null).run();
    const totalPago=pago+parcela;
    const status=totalPago>=Number(despesa.amount_cents) ? "PAGO" : "PARCIAL";
    await env.DB.prepare(`UPDATE expenses SET status=?,payment_date=?,payment_method=?,payment_observation=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(status,data,forma,observacao,despesa.id).run();
    return resposta({sucesso:true,dados:{paymentId:id,valor:parcela/100,totalPago:totalPago/100,saldoRestante:Math.max(0,Number(despesa.amount_cents)-totalPago)/100,status}});
  } catch(e) {
    console.error("ERRO AO REGISTRAR PAGAMENTO PARCIAL:",e?.message||String(e));
    return resposta({sucesso:false,mensagem:"Não foi possível registrar a parcela. Verifique se a atualização do banco foi aplicada."},500);
  }
}

async function vincularAnexoPagamento(env, body) {
  const admin=await validarSessao(body.token,env);
  if(!admin) return resposta({sucesso:false,mensagem:"Sessão inválida ou expirada."},401);
  const paymentId=String(body.paymentId||"").trim();
  const fileId=String(body.fileId||"").trim();
  const fileName=String(body.nome||"").trim();
  const description=String(body.descricao||"").trim();
  const url=String(body.url||"").trim();
  if(!paymentId||!fileId||!fileName||!description) return resposta({sucesso:false,mensagem:"Informe o arquivo e sua descrição."},400);
  try {
    const pagamento=await env.DB.prepare(`SELECT p.id FROM expense_payments p JOIN expenses e ON e.id=p.expense_id WHERE p.id=? AND e.event_id=?`).bind(paymentId,String(body.evento||"").toUpperCase()).first();
    if(!pagamento) return resposta({sucesso:false,mensagem:"Parcela não encontrada."},404);
    const id=crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO expense_payment_attachments (id,payment_id,drive_file_id,file_name,description,drive_url) VALUES (?,?,?,?,?,?)`).bind(id,paymentId,fileId,fileName,description,url||null).run();
    return resposta({sucesso:true,dados:{id,paymentId,fileId,nome:fileName,descricao:description,url}});
  } catch(e) {
    console.error("ERRO AO VINCULAR ANEXO:",e?.message||String(e));
    return resposta({sucesso:false,mensagem:"Arquivo foi enviado ao Drive, mas não foi possível registrar sua descrição no banco."},500);
  }
}


async function uploadAnexoPatrocinioViaDrive(env, body) {
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({sucesso:false,mensagem:"Sessão inválida ou expirada."},401);
  if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) return resposta({sucesso:false,mensagem:"Integração segura com Google Drive não configurada no Worker."},500);
  const evento = String(body.evento || "").trim().toUpperCase();
  const recebimentoId = String(body.recebimentoId || "").trim();
  const nome = String(body.nome || "").trim();
  const mimeType = String(body.mimeType || "").trim().toLowerCase();
  const arquivoBase64 = String(body.arquivoBase64 || "").trim();
  if (!evento || !nome || !arquivoBase64) return resposta({sucesso:false,mensagem:"Informe o evento e o arquivo."},400);
  if (!recebimentoId || recebimentoId.length > 150 || /[\\/]/.test(recebimentoId)) return resposta({sucesso:false,mensagem:"Identificador do recebimento inválido."},400);
  if (!(await acessoEventoPermitido(admin, evento, env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento."},403);
  if (!["application/pdf","image/jpeg","image/png"].includes(mimeType)) return resposta({sucesso:false,mensagem:"Formato não permitido. Envie PDF, JPG ou PNG."},400);
  if (arquivoBase64.length > 7 * 1024 * 1024) return resposta({sucesso:false,mensagem:"Arquivo muito grande. O limite é de 5 MB."},400);
  const recebimento = await env.DB.prepare("SELECT id FROM sponsorship_receipts WHERE id=? AND event_id=? LIMIT 1").bind(recebimentoId,evento).first();
  if (!recebimento) return resposta({sucesso:false,mensagem:"Recebimento de patrocínio não encontrado."},404);
  const payload = {action:"uploadAnexoPatrocinioWorker",internalSecret:env.GAS_UPLOAD_SECRET,evento,recebimentoId,nome,mimeType,arquivoBase64};
  try {
    const upstream = await fetch(env.GAS_WEBAPP_URL,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify(payload),redirect:"follow"});
    const raw = await upstream.text();
    let result;
    try { result = JSON.parse(raw); } catch (_) { return resposta({sucesso:false,mensagem:"O Google Apps Script retornou uma resposta inválida."},502); }
    if (!upstream.ok || !result.sucesso || !result.dados?.fileId) return resposta({sucesso:false,mensagem:result.mensagem||"Não foi possível enviar o comprovante ao Google Drive."},502);
    const arquivo = result.dados;
    await env.DB.prepare("INSERT INTO sponsorship_documents (id,event_id,receipt_id,drive_file_id,file_name,mime_type,file_size,drive_url,created_by) VALUES (?,?,?,?,?,?,?,?,?)").bind(
      crypto.randomUUID(),evento,recebimentoId,String(arquivo.fileId),String(arquivo.nome||nome),
      String(arquivo.mimeType||mimeType),Number(arquivo.tamanho||0),String(arquivo.url||""),admin.id||null
    ).run();
    return resposta({sucesso:true,dados:{...arquivo,recebimentoId}});
  } catch(error) {
    console.error("ERRO NO UPLOAD DO COMPROVANTE DE PATROCÍNIO:",error?.message||String(error));
    return resposta({sucesso:false,mensagem:"Falha ao salvar ou vincular o anexo do patrocínio."},502);
  }
}

async function obterArquivoComprovantePatrocinio(request, env) {
  const body = await request.json().catch(() => ({}));
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({sucesso:false,mensagem:"Sessão inválida ou expirada."},401);
  const evento = String(body.evento || "").trim().toUpperCase();
  const fileId = String(body.fileId || "").trim();
  if (!evento || !fileId) return resposta({sucesso:false,mensagem:"Comprovante inválido."},400);
  if (!(await acessoEventoPermitido(admin, evento, env))) return resposta({sucesso:false,mensagem:"Você não possui acesso a este evento."},403);
  const novo = await env.DB.prepare("SELECT d.id, d.receipt_id FROM sponsorship_documents d INNER JOIN sponsorship_receipts r ON r.id=d.receipt_id AND r.event_id=d.event_id WHERE d.drive_file_id=? AND d.event_id=? LIMIT 1").bind(fileId,evento).first();
  const legado = novo ? null : await env.DB.prepare("SELECT id FROM sponsorship_receipts WHERE proof_file_id=? AND event_id=? LIMIT 1").bind(fileId,evento).first();
  const recebimentoId = String(novo?.receipt_id || legado?.id || "");
  if (!novo && !legado) return resposta({sucesso:false,mensagem:"Comprovante não encontrado ou sem permissão."},404);
  if (!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET) return resposta({sucesso:false,mensagem:"Integração com Google Drive não configurada."},500);
  try {
    const upstream = await fetch(env.GAS_WEBAPP_URL,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify({action:"getSponsorshipAttachmentWorker",internalSecret:env.GAS_UPLOAD_SECRET,evento,recebimentoId,fileId,legado:!novo}),redirect:"follow"});
    const raw = await upstream.text();
    let result;
    try { result = JSON.parse(raw); } catch (_) { return resposta({sucesso:false,mensagem:"O Google Drive retornou uma resposta inválida."},502); }
    if (!upstream.ok || !result.sucesso || !result.dados?.base64) return resposta({sucesso:false,mensagem:result.mensagem||"Não foi possível obter o comprovante."},502);
    const dados=result.dados;
    const binary=atob(dados.base64);
    const bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
    const mime=String(dados.mimeType||"application/octet-stream").toLowerCase();
    const inline=mime==="application/pdf"||mime.startsWith("image/");
    const nome=String(dados.nome||"comprovante").replace(/[\r\n"\\]/g,"_");
    const headers=new Headers(CORS_HEADERS);
    headers.set("Content-Type",mime);
    headers.set("Content-Disposition",(inline?"inline":"attachment")+'; filename="'+nome+'"; filename*=UTF-8\'\''+encodeURIComponent(nome));
    headers.set("Cache-Control","private, no-store, max-age=0");
    headers.set("X-Content-Type-Options","nosniff");
    return new Response(bytes,{status:200,headers});
  } catch(error) {
    console.error("ERRO AO OBTER COMPROVANTE DE PATROCÍNIO:",error?.message||String(error));
    return resposta({sucesso:false,mensagem:"Falha ao carregar o comprovante do Google Drive."},502);
  }
}

async function gerenciarPatrocinios(request, env) {
  const body = await request.json();
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);
  const evento = String(body.evento || "").trim().toUpperCase();
  if (!evento || evento.length > 100) return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);
  const existe = await env.DB.prepare("SELECT id FROM events WHERE id=? LIMIT 1").bind(evento).first();
  if (!existe) return resposta({ sucesso: false, mensagem: "Evento não encontrado." }, 404);
  try {
    if (body.action === "uploadAnexoPatrocinio") return await uploadAnexoPatrocinioViaDrive(env, body);
    if (body.action === "criarPatrocinio" || body.action === "editarPatrocinio") {
      const patrocinador = String(body.patrocinador || "").trim();
      const valor = Number(body.valor);
      const data = String(body.dataRecebimento || "").trim();
      const forma = String(body.formaPagamento || "").trim();
      const observacoes = String(body.observacoes || "").trim();
      const proofFileId = String(body.proofFileId || "").trim();
      const proofFileName = String(body.proofFileName || "").trim();
      const proofUrl = String(body.proofUrl || "").trim();
      if (!patrocinador || patrocinador.length > 150) return resposta({sucesso:false,mensagem:"Informe um nome de patrocinador válido."},400);
      if (!Number.isFinite(valor) || valor <= 0 || valor > 999999999) return resposta({sucesso:false,mensagem:"Informe um valor válido."},400);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || Number.isNaN(Date.parse(data + "T00:00:00Z"))) return resposta({sucesso:false,mensagem:"Informe uma data válida."},400);
      if (!forma || forma.length > 40) return resposta({sucesso:false,mensagem:"Selecione a forma de pagamento."},400);
      const cents = Math.round(valor * 100);
      if (body.action === "criarPatrocinio") {
        const id = crypto.randomUUID();
        await env.DB.prepare(`INSERT INTO sponsorship_receipts (id,event_id,sponsor_name,amount_cents,received_date,payment_method,notes,created_by,proof_file_id,proof_file_name,proof_url) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(id,evento,patrocinador,cents,data,forma,observacoes,admin.id||null,proofFileId||null,proofFileName||null,proofUrl||null).run();
        return resposta({sucesso:true,mensagem:"Recebimento de patrocínio registrado.",dados:{id}});
      }
      const id = String(body.id || "");
      if (!id) return resposta({sucesso:false,mensagem:"Identificador do recebimento inválido."},400);
      const atual = await env.DB.prepare("SELECT id,proof_file_id,proof_file_name,proof_url FROM sponsorship_receipts WHERE id=? AND event_id=?").bind(id,evento).first();
      if (!atual) return resposta({sucesso:false,mensagem:"Recebimento não encontrado."},404);
      await env.DB.prepare(`UPDATE sponsorship_receipts SET sponsor_name=?,amount_cents=?,received_date=?,payment_method=?,notes=?,proof_file_id=?,proof_file_name=?,proof_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=?`).bind(patrocinador,cents,data,forma,observacoes,proofFileId||atual.proof_file_id,proofFileName||atual.proof_file_name,proofUrl||atual.proof_url,id,evento).run();
      return resposta({sucesso:true,mensagem:"Recebimento atualizado.",dados:{id}});
    }
    if (body.action === "excluirPatrocinio") {
      const id = String(body.id || "");
      if (!id) return resposta({sucesso:false,mensagem:"Identificador do recebimento inválido."},400);
      const atual = await env.DB.prepare("SELECT id FROM sponsorship_receipts WHERE id=? AND event_id=? LIMIT 1").bind(id,evento).first();
      if (!atual) return resposta({sucesso:false,mensagem:"Recebimento não encontrado."},404);
      await env.DB.prepare("DELETE FROM sponsorship_documents WHERE receipt_id=? AND event_id=?").bind(id,evento).run();
      await env.DB.prepare("DELETE FROM sponsorship_receipts WHERE id=? AND event_id=?").bind(id,evento).run();
      return resposta({sucesso:true,mensagem:"Recebimento excluído.",dados:{id}});
    }
    const result = await env.DB.prepare("SELECT id,sponsor_name,amount_cents,received_date,payment_method,notes,proof_file_id,proof_file_name,proof_url,created_at FROM sponsorship_receipts WHERE event_id=? ORDER BY received_date DESC,created_at DESC").bind(evento).all();
    const anexosResult = await env.DB.prepare("SELECT receipt_id,drive_file_id,file_name,mime_type,file_size,drive_url,created_at FROM sponsorship_documents WHERE event_id=? ORDER BY created_at ASC,id ASC").bind(evento).all();
    const anexosPorRecebimento = new Map();
    for (const a of anexosResult.results || []) {
      if (!anexosPorRecebimento.has(a.receipt_id)) anexosPorRecebimento.set(a.receipt_id, []);
      anexosPorRecebimento.get(a.receipt_id).push({fileId:a.drive_file_id,nome:a.file_name||"Anexo",mimeType:a.mime_type||"",tamanho:Number(a.file_size||0),url:a.drive_url||"",criadoEm:a.created_at||""});
    }
    const patrocinios = (result.results || []).map(x => ({
      id:x.id,patrocinador:x.sponsor_name||"",valor:Number(x.amount_cents||0)/100,
      dataRecebimento:x.received_date||"",formaPagamento:x.payment_method||"",
      observacoes:x.notes||"",proofFileId:x.proof_file_id||"",
      proofFileName:x.proof_file_name||"",proofUrl:x.proof_url||"",
      anexos:anexosPorRecebimento.get(x.id)||[],criadoEm:x.created_at||""
    }));
    return resposta({sucesso:true,dados:{evento,patrocinios,totalRecebido:patrocinios.reduce((s,x)=>s+Math.round(x.valor*100),0)/100}});
  } catch (erro) {
    console.error("ERRO AO GERENCIAR PATROCÍNIOS:",erro?.message||String(erro));
    return resposta({sucesso:false,mensagem:"Não foi possível processar os patrocínios no D1."},500);
  }
}



/* =====================================================
   CONSULTA PÚBLICA DE INSCRIÇÃO POR CPF
   Retorna somente dados básicos da inscrição.
   ===================================================== */
async function verificarCadastroCpfPublico(request, env) {
  try {
    const body = await request.json().catch(() => ({}));
    const evento = String(body.evento || "").trim().toUpperCase();
    const cpfs = (Array.isArray(body.cpfs) ? body.cpfs : [body.cpf])
      .map(value => String(value || "").replace(/\D/g, ""))
      .filter(Boolean);
    if (!evento || evento.length > 100) return resposta({sucesso:false,mensagem:"Evento inválido."},400);
    if (!cpfs.length || cpfs.length > 2 || cpfs.some(cpf => !/^\d{11}$/.test(cpf) || !validarCpfWorker(cpf))) {
      return resposta({sucesso:false,mensagem:"Informe um ou dois CPFs válidos."},400);
    }
    if (new Set(cpfs).size !== cpfs.length) {
      return resposta({sucesso:false,mensagem:"Os atletas precisam informar CPFs diferentes."},400);
    }
    const resultados = await Promise.all(cpfs.map(async cpf => {
      const registro = await env.DB.prepare(`
        SELECT id FROM registrations
        WHERE event_id=? AND (cpf_normalized=? OR REPLACE(REPLACE(REPLACE(cpf,'.',''),'-',''),' ','')=?)
        LIMIT 1
      `).bind(evento,cpf,cpf).first();
      return {cpf,jaCadastrado:Boolean(registro)};
    }));
    return resposta({sucesso:true,dados:{
      jaCadastrado:resultados.some(item=>item.jaCadastrado),
      resultados
    }});
  } catch (erro) {
    console.error("ERRO AO VERIFICAR CPF PÚBLICO:",erro?.message||String(erro));
    return resposta({sucesso:false,mensagem:"Não foi possível verificar o CPF. Tente novamente."},500);
  }
}

async function consultarStatusPorReferenciaPublica(request, env) {
  try {
    const body = await request.json().catch(() => ({}));
    const evento = String(body.evento || "").trim().toUpperCase();
    const ref = String(body.ref || "").trim();
    if (!evento || evento.length > 100 || !/^REG-[0-9A-F-]{36}$/i.test(ref)) {
      return resposta({ sucesso: false, mensagem: "Referência de inscrição inválida." }, 400);
    }
    const atleta = await env.DB.prepare(`
      SELECT r.id, r.category_name, r.payment_status, r.registration_status, r.amount_cents, r.pair_id,
             (SELECT rt.name
              FROM categories c
              LEFT JOIN routes rt ON rt.id = c.route_id AND rt.event_id = c.event_id
              WHERE c.event_id = r.event_id AND lower(c.name) = lower(r.category_name)
              LIMIT 1) AS route_name
      FROM registrations r WHERE r.event_id = ? AND r.id = ? LIMIT 1
    `).bind(evento, ref).first();
    if (!atleta) return resposta({ sucesso: false, mensagem: "Não localizamos esta inscrição." }, 404);
    let registros = [atleta];
    if (atleta.pair_id) {
      const dupla = await env.DB.prepare(`
        SELECT id, payment_status, registration_status, amount_cents, pair_id
        FROM registrations WHERE event_id = ? AND pair_id = ? ORDER BY registration_number
      `).bind(evento, atleta.pair_id).all();
      if (dupla.results?.length) registros = dupla.results;
    }
    const pagamentoAtleta=String(atleta.payment_status||"").toUpperCase();
    const statusInscricaoAtleta=String(atleta.registration_status||"").toUpperCase();
    const pagamentoDupla=atleta.pair_id
      ? (registros.length===2&&registros.every(x=>String(x.payment_status||"").toUpperCase()==="PAGO")?"PAGO":"PENDENTE")
      : pagamentoAtleta;
    const statusInscricaoDupla=atleta.pair_id
      ? (registros.length===2&&registros.every(x=>String(x.registration_status||"").toUpperCase()==="CONFIRMADO")?"CONFIRMADO":"PENDENTE")
      : statusInscricaoAtleta;
    return resposta({ sucesso: true, dados: {
      dupla: Boolean(atleta.pair_id),
      categoria: atleta.category_name || "",
      percurso: atleta.route_name || "",
      pagamento: pagamentoDupla,
      statusInscricao: statusInscricaoDupla,
      pagamentoAtleta,
      statusInscricaoAtleta,
      pagamentoDupla,
      statusInscricaoDupla,
      atletas: []
    }});
  } catch (erro) {
    console.error("ERRO NA CONSULTA DE STATUS POR REFERÊNCIA:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível consultar o pagamento. Tente novamente." }, 500);
  }
}
async function completarCadastroAtletaDuplaPublico(request, env) {
  await garantirColunaIdadeMinimaCategorias(env);
  await garantirColunaCodigoAcesso(env);
  try {
    const body=await request.json().catch(()=>({}));
    const evento=String(body.evento||"").trim().toUpperCase(),cpf=String(body.cpf||"").replace(/\D/g,""),codigoAcesso=String(body.codigoAcesso||"").trim(),a=body.atleta||{};
    if(!evento||evento.length>100||!/^\d{11}$/.test(cpf)||!validarCpfWorker(cpf))return resposta({sucesso:false,mensagem:"Informe o evento e um CPF válido."},400);
    const registro=await env.DB.prepare("SELECT * FROM registrations WHERE event_id=? AND cpf_normalized=? AND pair_id IS NOT NULL LIMIT 1").bind(evento,cpf).first();
    if(!registro)return resposta({sucesso:false,mensagem:"Não localizamos uma inscrição de dupla com este CPF."},404);
    const isAtleta2=String(registro.registration_number||"").endsWith("-2");
    if(!isAtleta2)return resposta({sucesso:false,mensagem:"Consulte usando o CPF do Atleta 2 para completar os dados dele."},400);
    if(codigoAcesso && !(await validarCodigoAcessoRegistro(registro,codigoAcesso)))return resposta({sucesso:false,mensagem:"Código de acesso inválido."},403);
    if(body.privacyPolicyAccepted!==true||body.privacyPolicyVersion!==PRIVACY_POLICY_VERSION)return resposta({sucesso:false,mensagem:"Leia a Política de Privacidade e confirme sua ciência para concluir seu cadastro."},400);
    if(registro.email&&registro.birth_date&&registro.sex&&registro.phone&&registro.state&&registro.city)return resposta({sucesso:true,mensagem:"O cadastro deste atleta já está completo. Atualizando a consulta...",dados:{cadastroCompleto:true,pagamento:String(registro.payment_status||"PENDENTE").toUpperCase(),statusInscricao:String(registro.registration_status||"PENDENTE").toUpperCase(),checkoutUrl:String(registro.checkout_url||""),orderNsu:String(registro.order_nsu||"")}});
    const nome=String(a.nome||registro.name||"").trim(),email=String(a.email||"").trim(),telefone=String(a.telefone||a.phone||"").trim();
    const nascimento=String(a.dataNascimento||a.birth_date||"").trim(),sr=String(a.sexo||a.sex||"").trim().toUpperCase();
    const sexo=["M","MASCULINO","HOMEM"].includes(sr)?"MASCULINO":["F","FEMININO","MULHER"].includes(sr)?"FEMININO":"";
    const estado=String(a.estado||a.state||"").trim().toUpperCase(),cidade=String(a.cidade||a.city||"").trim(),pcd=String(a.pcd||"NAO").trim().toUpperCase(),equipe=String(a.equipe||a.team||"").trim();
    if(!nome||!email||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||telefone.replace(/\D/g,"").length<10||!sexo||!estado||!cidade||!/^\d{4}-\d{2}-\d{2}$/.test(nascimento))return resposta({sucesso:false,mensagem:"Preencha todos os dados obrigatórios do Atleta 2."},400);
    const categoria=await env.DB.prepare("SELECT min_age,max_age,required_documents,is_local,composition FROM categories WHERE event_id=? AND lower(name)=lower(?) LIMIT 1").bind(evento,registro.category_name).first();
    if(!categoria)return resposta({sucesso:false,mensagem:"Não foi possível validar a categoria da dupla."},404);
    const eventoData=await env.DB.prepare("SELECT event_date FROM events WHERE id=? LIMIT 1").bind(evento).first();
    const idade=calcularIdadeNaData_(nascimento,eventoData?.event_date);
    if(idade===null)return resposta({sucesso:false,mensagem:"Informe uma data de nascimento válida, anterior ou igual à data do evento."},400);
    if(categoria.min_age!=null&&idade<Number(categoria.min_age))return resposta({sucesso:false,mensagem:"O Atleta 2 não atende à idade mínima desta categoria na data do evento."},400);
    if(categoria.max_age!=null&&idade>Number(categoria.max_age))return resposta({sucesso:false,mensagem:"O Atleta 2 não atende à idade máxima desta categoria na data do evento."},400);
    const parceiro=await env.DB.prepare("SELECT sex,payment_status,amount_cents FROM registrations WHERE event_id=? AND pair_id=? AND id<>? LIMIT 1").bind(evento,registro.pair_id,registro.id).first();
    if(String(parceiro?.payment_status||"").toUpperCase()!=="PAGO")return resposta({sucesso:false,mensagem:"O Atleta 1 precisa realizar o primeiro pagamento antes de você concluir seu cadastro. Aguarde a confirmação e consulte novamente."},409);
    const comp=String(categoria.composition||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase();
    if(comp.includes("MASCULINA")&&(sexo!=="MASCULINO"||parceiro?.sex!=="MASCULINO"))return resposta({sucesso:false,mensagem:"Esta categoria exige dois atletas do sexo masculino."},400);
    if(comp.includes("FEMININA")&&(sexo!=="FEMININO"||parceiro?.sex!=="FEMININO"))return resposta({sucesso:false,mensagem:"Esta categoria exige duas atletas do sexo feminino."},400);
    if(comp.includes("MISTA")&&sexo===parceiro?.sex)return resposta({sucesso:false,mensagem:"Esta categoria exige uma atleta e um atleta."},400);
    const obrigatorios=documentosCategoria(categoria.required_documents);
    if(Number(categoria.is_local)===1&&!obrigatorios.includes("COMPROVANTE_RESIDENCIA"))obrigatorios.push("COMPROVANTE_RESIDENCIA");
    const docs=Array.isArray(a.documentos)?a.documentos:[];
    const permitidos=new Set(["application/pdf","image/jpeg","image/png","image/webp"]);
    const porTipo=new Map();
    for(const d of docs){
      const tipo=String(d.tipo||"").trim().toUpperCase();
      if(porTipo.has(tipo))return resposta({sucesso:false,mensagem:"O mesmo tipo de documento foi enviado mais de uma vez para o Atleta 2."},400);
      porTipo.set(tipo,d);
    }
    for(const tipo of obrigatorios){
      const d=porTipo.get(tipo);
      if(!d||!String(d.arquivoBase64||"").trim())return resposta({sucesso:false,mensagem:"Anexe o documento obrigatório "+tipo+" do Atleta 2."},400);
    }
    for(const d of docs){
      const tipo=String(d.tipo||"").trim().toUpperCase();
      const mime=String(d.mimeType||"").trim().toLowerCase();
      const base64=String(d.arquivoBase64||"").replace(/\s/g,"");
      if(!obrigatorios.includes(tipo))return resposta({sucesso:false,mensagem:"Documento não solicitado na categoria: "+tipo+"."},400);
      if(!permitidos.has(mime))return resposta({sucesso:false,mensagem:"Formato não permitido. Envie PDF, JPG, PNG ou WEBP."},400);
      if(!base64||base64.length>7*1024*1024||!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)||base64.length%4===1)
        return resposta({sucesso:false,mensagem:"Arquivo vazio ou inválido. Envie novamente o documento."},400);
      let bytes;
      try{
        const binario=atob(base64);
        bytes=new Uint8Array(binario.length);
        for(let i=0;i<binario.length;i++)bytes[i]=binario.charCodeAt(i);
      }catch(_){return resposta({sucesso:false,mensagem:"Arquivo inválido ou corrompido. Envie novamente o documento."},400);}
      if(!bytes.length||bytes.length>5*1024*1024)return resposta({sucesso:false,mensagem:"Cada documento deve ter no máximo 5 MB."},400);
      const comecaCom=(assinatura)=>assinatura.every((valor,indice)=>bytes[indice]===valor);
      let assinaturaValida=false;
      if(mime==="application/pdf")assinaturaValida=comecaCom([0x25,0x50,0x44,0x46,0x2D]);
      else if(mime==="image/jpeg")assinaturaValida=comecaCom([0xFF,0xD8,0xFF]);
      else if(mime==="image/png")assinaturaValida=comecaCom([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A]);
      else if(mime==="image/webp")assinaturaValida=bytes.length>=12&&comecaCom([0x52,0x49,0x46,0x46])&&bytes[8]===0x57&&bytes[9]===0x45&&bytes[10]===0x42&&bytes[11]===0x50;
      if(!assinaturaValida)return resposta({sucesso:false,mensagem:"O conteúdo do arquivo não corresponde ao formato informado."},400);
    }
    for(const d of docs){const salvo=await uploadDocumentoInscricaoDrive(env,{...d,evento,nomeAtleta:nome,cpf},String(registro.registration_number||"").split("-")[0]);const documentId="RDOC-"+crypto.randomUUID().toUpperCase();await env.DB.prepare("INSERT INTO registration_documents(id,registration_id,file_name,object_key,content_type) VALUES(?,?,?,?,?)").bind(documentId,registro.id,String(d.tipo).toUpperCase()+" - "+String(d.nome||"documento"),"drive:"+salvo.fileId,String(d.mimeType||"application/octet-stream")).run();await registrarDocumentoNaFila(env,documentId,evento,registro.id,d.tipo);}
    const pagamentoDividido=Number(registro.amount_cents||0)>0&&Number(parceiro?.amount_cents||0)>0;
    const pago=String(registro.payment_status||"").toUpperCase()==="PAGO"||(!pagamentoDividido&&String(parceiro?.payment_status||"").toUpperCase()==="PAGO");
    await env.DB.prepare("UPDATE registrations SET name=?,email=?,phone=?,birth_date=?,sex=?,state=?,city=?,pcd=?,team=?,payment_status=CASE WHEN ?=1 THEN 'PAGO' ELSE payment_status END,registration_status=CASE WHEN ?=1 THEN 'CONFIRMADO' ELSE 'PENDENTE' END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=? AND pair_id=?").bind(nome,email,telefone,nascimento,sexo,estado,cidade,pcd,equipe||null,pago?1:0,pago?1:0,registro.id,evento,registro.pair_id).run();
    await env.DB.prepare(`
      INSERT OR IGNORE INTO registration_privacy_acknowledgements
        (id,registration_id,event_id,policy_version,source)
      VALUES (?,?,?,?,?)
    `).bind(`PRIV-${crypto.randomUUID().toUpperCase()}`,registro.id,evento,PRIVACY_POLICY_VERSION,"CONCLUSAO_ATLETA_DUPLA").run();

    // No pagamento dividido, o Atleta 2 recebe seu próprio checkout após concluir o cadastro.
    // O link e o order_nsu ficam gravados no registro do próprio atleta.
    let checkoutAtleta2 = null;
    const valorAtleta2 = Number(registro.amount_cents || 0);
    if (valorAtleta2 > 0 && String(registro.payment_status || "").toUpperCase() !== "PAGO") {
      if (registro.checkout_url && registro.order_nsu) {
        checkoutAtleta2 = { url: registro.checkout_url, order_nsu: registro.order_nsu };
      } else {
        const eventoCheckout = await env.DB.prepare("SELECT registration_end_date FROM events WHERE id=? LIMIT 1").bind(evento).first();
        const periodoCheckout = obterPeriodoInscricoes(eventoCheckout);
        if (periodoCheckout.aberto) {
          const checkout = await criarCheckoutInfinitePayWorker(env, {
            numero: String(registro.registration_number || "").split("-")[0],
            ref: registro.id,
            orderSuffix: "A2",
            evento,
            nome,
            email,
            telefone,
            valor: valorAtleta2 / 100,
            validUntil: validadeCheckoutEvento(eventoCheckout.registration_end_date)
          });
          await env.DB.prepare("UPDATE registrations SET order_nsu=?,checkout_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=? AND pair_id=?")
            .bind(checkout.order_nsu, checkout.url, registro.id, evento, registro.pair_id).run();
          checkoutAtleta2 = { url: checkout.url, order_nsu: checkout.order_nsu };
        }
      }
    }

    const mensagemCadastro=pago
      ? "Cadastro concluído. Seu pagamento está confirmado."
      : pagamentoDividido
        ? "Cadastro concluído. A dupla será confirmada após os dois atletas realizarem suas partes do pagamento."
        : "Cadastro concluído. Aguardando a confirmação do pagamento integral pelo Atleta 1.";
    return resposta({sucesso:true,mensagem:mensagemCadastro,dados:{
      cadastroCompleto:true,
      pagamento:pago?"PAGO":"PENDENTE",
      statusInscricao:pago?"CONFIRMADO":"PENDENTE",
      checkoutUrl:checkoutAtleta2?.url || "",
      orderNsu:checkoutAtleta2?.order_nsu || ""
    }});
  }catch(e){console.error("ERRO AO COMPLETAR CADASTRO DA DUPLA:",e?.message||String(e));return resposta({sucesso:false,mensagem:e?.message||"Não foi possível concluir o cadastro do Atleta 2."},500);}
}



const REGULAMENTO_TEXTO_URL = "https://itaitinga-mtb-inscricoes.pages.dev/assets/docs/regulamento-oficial.txt";

async function obterContextoRegulamento() {
  try {
    // Chave por minuto reduz o risco de servir uma cópia antiga após a publicação.
    const versaoCache = Math.floor(Date.now() / 60000);
    const upstream = await fetch(`${REGULAMENTO_TEXTO_URL}?v=${versaoCache}`, {
      headers: { "Accept": "text/plain", "Cache-Control": "no-cache" },
      cf: { cacheTtl: 60, cacheEverything: true }
    });
    if (!upstream.ok) {
      return { status: "INDISPONIVEL", conteudo: "", mensagem: "O texto extraído do regulamento ainda não está publicado." };
    }

    const textoOriginal = (await upstream.text()).replace(/\u0000/g, "").trim();
    if (textoOriginal.length < 100) {
      return { status: "INDISPONIVEL", conteudo: "", mensagem: "O texto do regulamento está vazio ou incompleto." };
    }

    const normalizado = textoOriginal.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
    const marcadoresMinuta = [
      "MINUTA PARA ANALISE",
      "VERSAO PARA ANALISE INTERNA",
      "NAO PUBLICAR",
      "DOCUMENTO DE TRABALHO",
      "DEFINICAO PENDENTE"
    ];
    if (marcadoresMinuta.some(marcador => normalizado.includes(marcador))) {
      return {
        status: "MINUTA",
        conteudo: "",
        mensagem: "O arquivo publicado está identificado como minuta ou contém definições pendentes; não deve ser usado como regra oficial."
      };
    }

    return {
      status: "OFICIAL",
      conteudo: textoOriginal.slice(0, 18000),
      mensagem: "Texto do regulamento publicado e sem marcadores de minuta."
    };
  } catch (erro) {
    console.error("ERRO AO CARREGAR TEXTO DO REGULAMENTO:", erro?.message || String(erro));
    return { status: "INDISPONIVEL", conteudo: "", mensagem: "Não foi possível carregar o texto do regulamento." };
  }
}

async function responderAssistentePublico(request, env) {
  try {
    const body = await request.json().catch(() => ({}));
    const evento = String(body.evento || "").trim().toUpperCase();
    const mensagem = String(body.mensagem || "").trim().slice(0, 1600);
    if (!evento || evento.length > 100) return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);
    if (!mensagem) return resposta({ sucesso: false, mensagem: "Digite sua dúvida para continuar." }, 400);
    if (mensagem.length < 2) return resposta({ sucesso: false, mensagem: "Digite uma dúvida um pouco mais completa." }, 400);

    // Pedidos para criar/gerar o avatar recebem o link direto do gerador.
    const pedeCriarAvatar =
      /\b(?:criar|fazer|gerar|montar)\b.{0,35}\b(?:meu|minha|um|uma)?\s*avatar\b/i.test(mensagem) ||
      /\b(?:quero|gostaria de|preciso de)\b.{0,35}\bavatar\b/i.test(mensagem) ||
      /\b(?:link|p[aá]gina)\b.{0,25}\b(?:do|para o)\s+avatar\b/i.test(mensagem);
    if (pedeCriarAvatar) {
      return resposta({
        sucesso: true,
        resposta: "Você pode criar seu avatar de Atleta Confirmado no portal! Acesse [CRIAR MEU AVATAR](https://itaitinga-mtb-inscricoes.pages.dev/avatar.html), escolha sua foto, ajuste o enquadramento na moldura e baixe a imagem. O processamento é feito no próprio navegador."
      });
    }

    // Pedidos de nova inscrição recebem o atalho direto para a seção do formulário.
    // Não confundir com dúvidas sobre inscrições já realizadas.
    const pedeNovaInscricao =
      /\b(?:quero|gostaria\s+de|desejo|preciso)\b.{0,35}\b(?:me\s+)?(?:inscrever|inscri[cç][aã]o)\b/i.test(mensagem) ||
      /\b(?:quero\s+)?(?:fazer|realizar|começar|iniciar)\b.{0,35}\b(?:(?:uma|minha)\s+)?(?:nova\s+)?inscri[cç][aã]o\b/i.test(mensagem) ||
      /\b(?:link|formul[aá]rio)\b.{0,30}\b(?:de\s+)?inscri[cç][aã]o\b/i.test(mensagem) ||
      /\b(?:inscrever[- ]me|nova\s+inscri[cç][aã]o)\b/i.test(mensagem);
    if (pedeNovaInscricao) {
      return resposta({
        sucesso: true,
        resposta: "Para fazer sua inscrição no Itaitinga MTB Race, acesse a seção de inscrições do portal: [Realizar minha inscrição](https://itaitinga-mtb-inscricoes.pages.dev/index.html#inscricao)."
      });
    }

    // Dados pessoais nunca devem ser enviados ao modelo. A consulta de inscrição
    // continua no fluxo próprio, protegido por limitação de tentativas.
    const contemDocumento = /(?:\b\d{11}\b|\b\d{3}[.\s]?\d{3}[.\s]?\d{3}[-\s]?\d{2}\b)/.test(mensagem);
    const contemContatoPessoal = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+?55\s*)?(?:\(?\d{2}\)?\s*)?9?\d{4}[-\s]?\d{4}/i.test(mensagem);
    // Só desvia para a consulta protegida quando há intenção clara de consultar
    // dados individuais (status, confirmação ou pagamento). Menções genéricas a
    // "minha inscrição" em dúvidas sobre regras ou procedimentos seguem para a IA.
    const pedeConsultaPessoal =
      /\b(?:consultar|consulta|verificar|acompanhar|acompanhamento)\b.{0,45}\b(?:minha|minhas|meu|meus)\b.{0,25}\b(inscri[cç][aã]o|pagamento|cadastro|protocolo)\b/i.test(mensagem) ||
      /\b(?:status|situa[cç][aã]o|andamento)\b.{0,25}\b(?:da\s+|do\s+)?(?:minha|minhas|meu|meus)\b.{0,25}\b(inscri[cç][aã]o|pagamento|cadastro|protocolo)\b/i.test(mensagem) ||
      /\b(?:minha|minhas|meu|meus)\b.{0,30}\b(inscri[cç][aã]o|pagamento|cadastro|protocolo)\b.{0,35}\b(?:est[aá]|foi|est[aá]o|est[aá]ria|confirmad[oa]|aprovad[oa]|pag[oa]|recebid[oa]|baixad[oa]|n[uú]mero|quando)\b/i.test(mensagem) ||
      // Relatos em primeira pessoa sobre PIX/pagamento que continua pendente
      // também são consultas individuais, mesmo sem a expressão "minha inscrição".
      /\b(?:paguei|fiz\s+(?:o\s+)?pix|realizei\s+(?:o\s+)?pagamento|efetuei\s+(?:o\s+)?pagamento)\b.{0,100}\b(?:pix|pagamento|pendente|confirmad[oa]|aprovad[oa]|compensad[oa]|baixad[oa])\b/i.test(mensagem) ||
      /\b(?:pix|pagamento)\b.{0,70}\b(?:ainda\s+)?(?:est[aá]\s+)?(?:pendente|sem\s+confirm[aç][aã]o|n[aã]o\s+(?:foi\s+)?confirmad[oa]|n[aã]o\s+baixou)\b/i.test(mensagem);
    if (contemDocumento || contemContatoPessoal || pedeConsultaPessoal) {
      return resposta({
        sucesso: true,
        resposta: "Opa! Para conferir sua inscrição ou o pagamento, acesse a consulta segura pelo portal: [Consultar minha inscrição](https://itaitinga-mtb-inscricoes.pages.dev/index.html#consulta). Informe seu CPF somente no formulário e conclua a verificação de segurança. Não envie CPF, documentos ou dados bancários aqui no chat."
      });
    }

    if (!env.AI || typeof env.AI.run !== "function") {
      return resposta({ sucesso: false, mensagem: "O atendimento inteligente está sendo configurado. Por enquanto, consulte as informações oficiais do evento ou fale com a organização." }, 503);
    }

    const eventoAtivo = await env.DB.prepare(
      "SELECT id, name, start_date, registration_end_date, event_date, maps_url, whatsapp_group_url FROM events WHERE id = ? AND active = 1 LIMIT 1"
    ).bind(evento).first();
    if (!eventoAtivo) return resposta({ sucesso: false, mensagem: "Evento não encontrado ou inativo." }, 404);

    const partesHoje = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Fortaleza", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date());
    const hojeFortaleza = `${partesHoje.find(p => p.type === "year").value}-${partesHoje.find(p => p.type === "month").value}-${partesHoje.find(p => p.type === "day").value}`;
    await garantirColunaIdadeMinimaCategorias(env);
    const [categoriasResult, percursosResult, loteAtual] = await Promise.all([
      env.DB.prepare(
        "SELECT c.id, c.name, c.min_age, c.max_age, c.max_registrations, c.is_local, c.participation_type, c.composition, c.required_documents, c.route_id, r.name AS route_name, r.distance_km AS route_distance_km FROM categories c LEFT JOIN routes r ON r.id = c.route_id AND r.event_id = c.event_id AND r.active = 1 WHERE c.event_id = ? AND c.active = 1 ORDER BY c.name"
      ).bind(evento).all(),
      env.DB.prepare(
        "SELECT name, distance_km, elevation_m, description FROM routes WHERE event_id = ? AND active = 1 ORDER BY sort_order, name"
      ).bind(evento).all(),
      env.DB.prepare(
        "SELECT id, name, general_amount_cents, local_amount_cents, double_amount_cents FROM batches WHERE event_id = ? AND active = 1 AND date(start_date) <= date(?) AND date(end_date) >= date(?) ORDER BY date(start_date) DESC, created_at DESC LIMIT 1"
      ).bind(evento, hojeFortaleza, hojeFortaleza).first()
    ]);

    const categoriasContexto = await Promise.all((categoriasResult.results || []).map(async c => {
      let tabelaPreco = loteAtual;
      if (loteAtual && c.route_id) {
        tabelaPreco = await env.DB.prepare(
          "SELECT general_amount_cents, local_amount_cents, double_amount_cents FROM batch_route_prices WHERE batch_id = ? AND route_id = ? AND event_id = ? LIMIT 1"
        ).bind(loteAtual.id, c.route_id, evento).first();
      }
      const dupla = String(c.participation_type || "INDIVIDUAL") === "DUPLA";
      const local = Number(c.is_local) === 1;
      const valorCentavos = dupla
        ? Number(tabelaPreco?.double_amount_cents ?? tabelaPreco?.general_amount_cents ?? 0)
        : (local
          ? Number(tabelaPreco?.local_amount_cents ?? tabelaPreco?.general_amount_cents ?? 0)
          : Number(tabelaPreco?.general_amount_cents ?? 0));
      return {
        nome: c.name,
        idadeMinima: c.min_age,
        idadeMaxima: c.max_age,
        categoriaLocal: local,
        tipoParticipacao: c.participation_type,
        composicao: c.composition,
        documentosExigidos: c.required_documents,
        percurso: c.route_name || null,
        distanciaKm: c.route_distance_km == null ? null : Number(c.route_distance_km),
        precoAtual: valorCentavos > 0 ? valorCentavos / 100 : null
      };
    }));

    const contextoEvento = {
      evento: {
        nome: eventoAtivo.name,
        data: eventoAtivo.event_date || null,
        aberturaInscricoes: eventoAtivo.start_date || null,
        encerramentoInscricoes: eventoAtivo.registration_end_date || null,
        inscricoesAbertas: obterPeriodoInscricoes(eventoAtivo).aberto,
        mapaGeral: eventoAtivo.maps_url || null,
        grupoWhatsapp: eventoAtivo.whatsapp_group_url || null,
        loteAtual: loteAtual?.name || null
      },
      categorias: categoriasContexto,
      percursos: (percursosResult.results || []).map(r => ({
        nome: r.name,
        distanciaKm: r.distance_km == null ? null : Number(r.distance_km),
        altimetriaM: r.elevation_m == null ? null : Number(r.elevation_m),
        descricao: r.description || ""
      }))
    };

    const contextoRegulamento = await obterContextoRegulamento();

    const historico = Array.isArray(body.historico) ? body.historico.slice(-4).filter(item => {
      const texto = String(item?.conteudo || "").trim();
      return texto && texto.length <= 700 && !/(?:\b\d{8,}\b|@|\bcpf\b|\btelefone\b|\be-?mail\b)/i.test(texto);
    }).map(item => ({
      role: item?.papel === "assistant" ? "assistant" : "user",
      content: String(item.conteudo).trim()
    })) : [];

    const contextoPrivacidade = [
      "Política de Privacidade do portal: responsável pelo tratamento: organização do Itaitinga MTB Race, sob responsabilidade de Jean Braz.",
      "Canal de privacidade e exercício de direitos: sac.itaitingamtbrace@gmail.com.",
      "O portal pode tratar nome, CPF, nascimento, sexo, telefone, e-mail, cidade, estado, equipe, categoria, dados de inscrição, situação e referências de pagamento, documentos exigidos pela categoria e dados técnicos de segurança.",
      "Finalidades: registrar e administrar inscrições, verificar requisitos, organizar atletas, conferir documentos, gerenciar pagamentos, prestar suporte, enviar comunicações operacionais, prevenir fraude e cumprir obrigações legais.",
      "Fornecedores descritos na política: Cloudflare (hospedagem, banco e segurança), Google (armazenamento integrado), InfinitePay (checkout e pagamentos). A organização informa que não comercializa dados pessoais.",
      "Pedidos de acesso, correção, informação, eliminação quando cabível e demais direitos devem ser encaminhados ao canal de privacidade. A organização pode confirmar a identidade e conservar dados quando houver fundamento legal.",
      "O registro de ciência da política não significa autorização irrestrita para qualquer uso dos dados."
    ].join("\n");

    const system = [
      "Você é a assistente virtual oficial do Itaitinga MTB Race. Responda sempre em português brasileiro, com clareza, educação e objetividade.",
      "Use exclusivamente os dados do evento, categorias e percursos fornecidos no contexto e as informações de privacidade abaixo. Não invente datas, horários, preços, regras, premiações, exigências, prazos ou links.",
      "Se a informação não estiver no contexto, diga que não consegue confirmá-la e oriente o participante a falar com a organização pelo canal oficial sac.itaitingamtbrace@gmail.com.",
      "REGULAMENTO: consulte o contexto REGULAMENTO VIGENTE fornecido nesta conversa. Só trate o texto como fonte oficial quando status for OFICIAL. Se status for MINUTA ou INDISPONIVEL, não use o conteúdo como regra; informe que o regulamento oficial ainda não está disponível e encaminhe dúvidas específicas à organização. Mesmo quando OFICIAL, responda apenas com regras expressamente sustentadas pelo texto, sem completar lacunas ou transformar itens pendentes em regras aprovadas. Se o texto não responder, diga que não consta no regulamento e oriente contato com a organização. Inclua o link [Consultar regulamento](https://itaitinga-mtb-inscricoes.pages.dev/assets/docs/regulamento-oficial.pdf) somente quando a pergunta tratar de regras do evento, categorias, prazos, obrigações ou quando a pessoa pedir o documento. Não inclua o link do regulamento em dúvidas sobre pagamento, PIX, confirmação, situação individual ou consulta de inscrição.",
      "INSCRIÇÃO E PAGAMENTO: explique procedimentos gerais de inscrição, categorias, etapas e dúvidas sobre regras sem exigir que a pessoa reformule a pergunta. Menções como 'minha inscrição' ou 'depois que me inscrevi' NÃO significam, por si só, pedido de consulta individual. Quando a pessoa relatar que já pagou/fez PIX e o pagamento continua pendente, ou perguntar se o próprio pagamento/inscrição foi confirmado, encaminhe para a consulta segura: [Consultar minha inscrição](https://itaitinga-mtb-inscricoes.pages.dev/index.html#consulta). Nesses casos, não inclua o link do regulamento. Nunca peça CPF, documento, senha, código de pagamento ou dados bancários no chat.",
      "PRIVACIDADE: não solicite dados pessoais ou sensíveis. Não revele dados de participantes. Para direitos LGPD, informe o e-mail sac.itaitingamtbrace@gmail.com. Não dê aconselhamento jurídico definitivo.",
      "Não afirme que executou cancelamento, alteração, reembolso ou qualquer ação no sistema. O chat apenas orienta; não altera inscrições nem pagamentos.",
      "Mantenha a resposta preferencialmente abaixo de 120 palavras. Se apropriado, indique o próximo passo mais útil."
    ].join("\n");

    const messages = [
      { role: "system", content: system + "\n\nDADOS ATUAIS DO EVENTO:\n" + JSON.stringify(contextoEvento) + "\n\nREGULAMENTO VIGENTE:\n" + JSON.stringify(contextoRegulamento) + "\n\nRESUMO DA POLÍTICA DE PRIVACIDADE:\n" + contextoPrivacidade },
      ...historico,
      { role: "user", content: mensagem }
    ];

    const geracao = await env.AI.run("@cf/google/gemma-4-26b-a4b-it", {
      messages,
      max_tokens: 420,
      temperature: 0.2,
      chat_template_kwargs: {
        enable_thinking: false
      }
    });

    // Workers AI pode devolver o texto em diferentes envelopes conforme o
    // formato do modelo. Aceitamos apenas conteúdo textual da resposta final.
    const conteudo = geracao?.response ??
      geracao?.choices?.[0]?.message?.content ??
      geracao?.result?.response ??
      geracao?.output_text ??
      "";
    const texto = (typeof conteudo === "string"
      ? conteudo
      : Array.isArray(conteudo)
        ? conteudo.map(parte => typeof parte === "string" ? parte : String(parte?.text || "")).join("")
        : "").trim();

    if (!texto) {
      console.error("ASSISTENTE SEM TEXTO NA RESPOSTA DO MODELO:", {
        chaves: geracao && typeof geracao === "object" ? Object.keys(geracao) : [],
        finishReason: geracao?.choices?.[0]?.finish_reason || null
      });
      return resposta({ sucesso: false, mensagem: "Não consegui formular uma resposta agora. Tente novamente ou fale com a organização." }, 502);
    }
    return resposta({ sucesso: true, resposta: texto });
  } catch (erro) {
    console.error("ERRO NO ASSISTENTE PUBLICO:", erro?.name || "Erro", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "O atendimento está temporariamente indisponível. Tente novamente em instantes." }, 503);
  }
}

function adicionarServerTimingDiagnostico(response, etapas) {
  if (!(response instanceof Response)) return response;
  const headers = new Headers(response.headers);
  const metricas = Object.entries(etapas)
    .map(([nome, duracao]) => `${nome};dur=${Math.max(0, Number(duracao) || 0).toFixed(1)}`)
    .join(", ");
  if (metricas) headers.set("Server-Timing", metricas);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function verificarLimiteApiPublica(request, env, rota, limite, janelaMs, bloqueioMs) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) {
    return resposta({ sucesso: false, mensagem: "Não foi possível validar a origem da requisição. Tente novamente." }, 503);
  }

  const agora = Date.now();
  const inicioJanela = agora - janelaMs;
  const bloqueioAte = agora + bloqueioMs;

  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
    const ipHash = bytesParaHex(new Uint8Array(digest));

    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS public_api_rate_limits (
        route_key TEXT NOT NULL,
        ip_hash TEXT NOT NULL,
        window_started_at INTEGER NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        blocked_until INTEGER,
        last_seen_at INTEGER NOT NULL,
        PRIMARY KEY (route_key, ip_hash)
      )
    `).run();

    const registro = await env.DB.prepare(`
      INSERT INTO public_api_rate_limits
        (route_key, ip_hash, window_started_at, request_count, blocked_until, last_seen_at)
      VALUES (?, ?, ?, 1, NULL, ?)
      ON CONFLICT(route_key, ip_hash) DO UPDATE SET
        request_count = CASE
          WHEN public_api_rate_limits.blocked_until > ?
            THEN public_api_rate_limits.request_count
          WHEN public_api_rate_limits.window_started_at <= ?
            THEN 1
          ELSE public_api_rate_limits.request_count + 1
        END,
        window_started_at = CASE
          WHEN public_api_rate_limits.blocked_until > ?
            THEN public_api_rate_limits.window_started_at
          WHEN public_api_rate_limits.window_started_at <= ?
            THEN ?
          ELSE public_api_rate_limits.window_started_at
        END,
        blocked_until = CASE
          WHEN public_api_rate_limits.blocked_until > ?
            THEN public_api_rate_limits.blocked_until
          WHEN public_api_rate_limits.window_started_at > ?
            AND public_api_rate_limits.request_count >= ?
            THEN ?
          ELSE NULL
        END,
        last_seen_at = ?
      RETURNING request_count, blocked_until
    `).bind(
      rota, ipHash, agora, agora,
      agora, inicioJanela,
      agora, inicioJanela, agora,
      agora, inicioJanela, limite, bloqueioAte,
      agora
    ).first();

    if (Number(registro?.blocked_until || 0) > agora) {
      const segundos = Math.max(1, Math.ceil((Number(registro.blocked_until) - agora) / 1000));
      const response = resposta({
        sucesso: false,
        mensagem: "Muitas tentativas em sequência. Aguarde um pouco e tente novamente.",
        retryAfter: segundos
      }, 429);
      response.headers.set("Retry-After", String(segundos));
      return response;
    }

    if (agora % 60_000 < 1_000) {
      await env.DB.prepare(
        "DELETE FROM public_api_rate_limits WHERE last_seen_at < ?"
      ).bind(agora - 24 * 60 * 60_000).run();
    }

    return null;
  } catch (erro) {
    console.error("ERRO AO APLICAR LIMITE NA API PÚBLICA:", rota, erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível validar a requisição agora. Tente novamente em instantes." }, 503);
  }
}

async function verificarLimiteConsultaCpf(request, env) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) {
    return resposta({ sucesso: false, mensagem: "Não foi possível validar a origem da consulta. Tente novamente." }, 503);
  }

  const agora = Date.now();
  const inicioJanela = agora - 60_000;
  const bloqueioAte = agora + 5 * 60_000;

  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
    const ipHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");

    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS public_registration_lookup_rate_limits (
        ip_hash TEXT PRIMARY KEY,
        window_started_at INTEGER NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        blocked_until INTEGER,
        last_seen_at INTEGER NOT NULL
      )
    `).run();

    const limite = await env.DB.prepare(`
      INSERT INTO public_registration_lookup_rate_limits
        (ip_hash, window_started_at, request_count, blocked_until, last_seen_at)
      VALUES (?, ?, 1, NULL, ?)
      ON CONFLICT(ip_hash) DO UPDATE SET
        request_count = CASE
          WHEN public_registration_lookup_rate_limits.blocked_until > ?
            THEN public_registration_lookup_rate_limits.request_count
          WHEN public_registration_lookup_rate_limits.window_started_at <= ?
            THEN 1
          ELSE public_registration_lookup_rate_limits.request_count + 1
        END,
        window_started_at = CASE
          WHEN public_registration_lookup_rate_limits.blocked_until > ?
            THEN public_registration_lookup_rate_limits.window_started_at
          WHEN public_registration_lookup_rate_limits.window_started_at <= ?
            THEN ?
          ELSE public_registration_lookup_rate_limits.window_started_at
        END,
        blocked_until = CASE
          WHEN public_registration_lookup_rate_limits.blocked_until > ?
            THEN public_registration_lookup_rate_limits.blocked_until
          WHEN public_registration_lookup_rate_limits.window_started_at > ?
            AND public_registration_lookup_rate_limits.request_count >= 5
            THEN ?
          ELSE NULL
        END,
        last_seen_at = ?
      RETURNING request_count, blocked_until
    `).bind(
      ipHash, agora, agora,
      agora, inicioJanela,
      agora, inicioJanela, agora,
      agora, inicioJanela, bloqueioAte,
      agora
    ).first();

    if (Number(limite?.blocked_until || 0) > agora) {
      // Registra uma única ocorrência por bloqueio. Tentativas durante o bloqueio
      // reutilizam o mesmo blocked_until e são ignoradas pela chave UNIQUE.
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS security_block_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ip_address TEXT NOT NULL,
          ip_hash TEXT NOT NULL,
          route_key TEXT NOT NULL,
          request_count INTEGER NOT NULL,
          blocked_at INTEGER NOT NULL,
          blocked_until INTEGER NOT NULL,
          UNIQUE (ip_hash, route_key, blocked_until)
        )
      `).run();
      await env.DB.prepare(`
        INSERT OR IGNORE INTO security_block_logs
          (ip_address, ip_hash, route_key, request_count, blocked_at, blocked_until)
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(
        ip, ipHash, "/public/registration-lookup",
        Number(limite.request_count || 6), agora, Number(limite.blocked_until)
      ).run();
      await env.DB.prepare("DELETE FROM security_block_logs WHERE blocked_at < ?")
        .bind(agora - 180 * 24 * 60 * 60 * 1000).run();
      const segundos = Math.max(1, Math.ceil((Number(limite.blocked_until) - agora) / 1000));
      return resposta({
        sucesso: false,
        mensagem: "Limite de consultas atingido. Aguarde alguns minutos e tente novamente.",
        retryAfter: segundos
      }, 429);
    }

    // Remove registros de IPs que não consultam há mais de 24 horas.
    if (agora % 60_000 < 1_000) {
      await env.DB.prepare(
        "DELETE FROM public_registration_lookup_rate_limits WHERE last_seen_at < ?"
      ).bind(agora - 24 * 60 * 60_000).run();
    }

    return null;
  } catch (erro) {
    console.error("ERRO AO APLICAR LIMITE DE CONSULTA POR CPF:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível realizar a consulta agora. Tente novamente em instantes." }, 503);
  }
}

async function consultarRelatorioBloqueiosSeguranca(request, env) {
  const body = await request.json().catch(() => ({}));
  const admin = await validarSessao(body.token, env);
  if (!admin) return resposta({ sucesso: false, mensagem: "Sessão inválida ou expirada." }, 401);
  if (Number(admin.is_superadmin || 0) !== 1) {
    return resposta({ sucesso: false, mensagem: "Acesso permitido somente ao administrador principal." }, 403);
  }

  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS security_block_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ip_address TEXT NOT NULL,
        ip_hash TEXT NOT NULL,
        route_key TEXT NOT NULL,
        request_count INTEGER NOT NULL,
        blocked_at INTEGER NOT NULL,
        blocked_until INTEGER NOT NULL,
        UNIQUE (ip_hash, route_key, blocked_until)
      )
    `).run();

    const hojePartes = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Fortaleza", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date());
    const hoje = `${hojePartes.find(p => p.type === "year").value}-${hojePartes.find(p => p.type === "month").value}-${hojePartes.find(p => p.type === "day").value}`;
    const dataInicioPadrao = new Date(Date.now() - 29 * 86400000);
    const partesInicio = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Fortaleza", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(dataInicioPadrao);
    const inicioPadrao = `${partesInicio.find(p => p.type === "year").value}-${partesInicio.find(p => p.type === "month").value}-${partesInicio.find(p => p.type === "day").value}`;
    const inicio = String(body.inicio || inicioPadrao);
    const fim = String(body.fim || hoje);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inicio) || !/^\d{4}-\d{2}-\d{2}$/.test(fim) || inicio > fim) {
      return resposta({ sucesso: false, mensagem: "Informe um período válido para o relatório." }, 400);
    }
    const de = Date.parse(`${inicio}T00:00:00-03:00`);
    const ate = Date.parse(`${fim}T23:59:59.999-03:00`);

    const [total, ips, ocorrencias] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS total, COUNT(DISTINCT ip_hash) AS ips FROM security_block_logs WHERE blocked_at BETWEEN ? AND ?")
        .bind(de, ate).first(),
      env.DB.prepare(`
        SELECT ip_address AS ip, COUNT(*) AS total_bloqueios,
               MIN(blocked_at) AS primeiro_bloqueio, MAX(blocked_at) AS ultimo_bloqueio
        FROM security_block_logs
        WHERE blocked_at BETWEEN ? AND ?
        GROUP BY ip_hash, ip_address
        ORDER BY total_bloqueios DESC, ultimo_bloqueio DESC
        LIMIT 100
      `).bind(de, ate).all(),
      env.DB.prepare(`
        SELECT id, ip_address AS ip, route_key AS rota, request_count AS tentativas,
               blocked_at AS bloqueado_em, blocked_until AS bloqueado_ate
        FROM security_block_logs
        WHERE blocked_at BETWEEN ? AND ?
        ORDER BY blocked_at DESC
        LIMIT 500
      `).bind(de, ate).all()
    ]);

    return resposta({
      sucesso: true,
      dados: {
        inicio, fim,
        totalBloqueios: Number(total?.total || 0),
        ipsBloqueados: Number(total?.ips || 0),
        porIp: ips.results || [],
        ocorrencias: ocorrencias.results || []
      }
    });
  } catch (erro) {
    console.error("ERRO AO CONSULTAR HISTÓRICO DE BLOQUEIOS:", erro?.message || String(erro));
    return resposta({ sucesso: false, mensagem: "Não foi possível carregar o relatório de bloqueios." }, 500);
  }
}

async function consultarInscricaoPublica(request, env) {
  try {
    await garantirColunaCodigoAcesso(env);
    const body=await request.json().catch(()=>({}));
    const evento=String(body.evento||"").trim().toUpperCase(),cpf=String(body.cpf||"").replace(/\D/g,""),codigoAcesso=String(body.codigoAcesso||"").trim();
    if(!evento||evento.length>100)return resposta({sucesso:false,mensagem:"Evento inválido."},400);
    if(!/^\d{11}$/.test(cpf)||!validarCpfWorker(cpf))return resposta({sucesso:false,mensagem:"Informe um CPF válido."},400);
    const eventoPeriodo=await env.DB.prepare("SELECT start_date,registration_end_date FROM events WHERE id=? LIMIT 1").bind(evento).first();
    const periodo=obterPeriodoInscricoes(eventoPeriodo);
    const atleta=await env.DB.prepare("SELECT id,registration_number,plate_number,name,email,phone,birth_date,sex,state,city,pcd,team,category_id,category_name,payment_status,registration_status,amount_cents,pair_id,checkout_url,order_nsu,access_token_hash FROM registrations WHERE event_id=? AND cpf_normalized=? LIMIT 1").bind(evento,cpf).first();
    if(!atleta)return resposta({sucesso:false,mensagem:"Não localizamos uma inscrição com este CPF."},404);
    const vagasEsgotadas=await verificarVagasEsgotadas(env,evento,atleta.category_id);
    const categoria=await env.DB.prepare("SELECT c.required_documents,c.is_local,r.name AS route_name FROM categories c LEFT JOIN routes r ON r.id=c.route_id AND r.event_id=c.event_id WHERE c.event_id=? AND lower(c.name)=lower(?) LIMIT 1").bind(evento,atleta.category_name).first();
    let parceiroPagoSemCodigo=false;
    if(!codigoAcesso && atleta.pair_id && String(atleta.registration_number||"").endsWith("-2")){
      const parceiro=await env.DB.prepare("SELECT payment_status FROM registrations WHERE event_id=? AND pair_id=? AND id<>? LIMIT 1").bind(evento,atleta.pair_id,atleta.id).first();
      parceiroPagoSemCodigo=String(parceiro?.payment_status||"").trim().toUpperCase()==="PAGO";
    }
    if(!codigoAcesso && !parceiroPagoSemCodigo){
      let membroPagamento=atleta;
      let pagamentoResumo=String(atleta.payment_status||"");
      if(atleta.pair_id){
        const membros=await env.DB.prepare(
          "SELECT registration_number,amount_cents,payment_status,checkout_url FROM registrations WHERE event_id=? AND pair_id=? ORDER BY registration_number"
        ).bind(evento,atleta.pair_id).all();
        const grupo=membros.results||[];
        const membrosComValor=grupo.filter(x=>Number(x.amount_cents||0)>0);
        // Se já existe checkout, ele é a fonte mais confiável para identificar
        // qual integrante concentra o pagamento (inclusive pagamento integral).
        const membroComCheckout=grupo.find(x=>String(x.checkout_url||"").trim());
        if(membroComCheckout){
          membroPagamento=membroComCheckout;
        }else if(membrosComValor.length===1){
          membroPagamento=membrosComValor[0];
        }else if(membrosComValor.length>1){
          membroPagamento=grupo.find(x=>String(x.registration_number||"")===String(atleta.registration_number||""))||atleta;
        }
        pagamentoResumo=membrosComValor.length
          ? (membrosComValor.every(x=>String(x.payment_status||"").trim().toUpperCase()==="PAGO")?"PAGO":(String(membroPagamento.payment_status||"").trim()||"PENDENTE"))
          : String(atleta.payment_status||"");
      }
      // A consulta por CPF deve mostrar somente o checkout do atleta consultado.
      // Em pagamento integral, o checkout do atleta 1 nunca deve ser exposto ao atleta 2.
      const checkoutExistente = String(atleta.checkout_url||"").trim();
      let checkoutHostValido=false;
      try{
        const checkoutUrlObj=new URL(checkoutExistente);
        checkoutHostValido=checkoutUrlObj.protocol==="https:"&&
          (checkoutUrlObj.hostname==="infinitepay.io"||checkoutUrlObj.hostname.endsWith(".infinitepay.io"));
      }catch(_){}
      let checkoutBasico = String(atleta.payment_status||"").trim().toUpperCase()==="PENDENTE"
        && Number(atleta.amount_cents||0)>0
        && periodo.aberto
        && !vagasEsgotadas
        && checkoutHostValido
          ? checkoutExistente
          : "";
      if(!atleta.pair_id&&String(atleta.payment_status||"").trim().toUpperCase()==="PENDENTE"&&Number(atleta.amount_cents||0)>0&&periodo.aberto&&!vagasEsgotadas&&!checkoutBasico){
        try{
          // A consulta básica por CPF pode recuperar somente o link de pagamento
          // da inscrição individual, sem liberar dados cadastrais protegidos.
          const checkout=await criarCheckoutInfinitePayWorker(env,{
            numero:String(atleta.registration_number).split("-")[0],ref:atleta.id,
            evento,nome:atleta.name,email:atleta.email,telefone:atleta.phone,
            valor:Number(atleta.amount_cents||0)/100,
            validUntil:validadeCheckoutEvento(eventoPeriodo.registration_end_date)
          });
          await env.DB.prepare("UPDATE registrations SET order_nsu=?,checkout_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=? AND payment_status='PENDENTE' AND (checkout_url IS NULL OR trim(checkout_url)='')").bind(checkout.order_nsu,checkout.url,atleta.id,evento).run();
          const atualizado=await env.DB.prepare("SELECT checkout_url FROM registrations WHERE id=? AND event_id=?").bind(atleta.id,evento).first();
          const urlCheckout=String(atualizado?.checkout_url||"").trim();
          try{
            const url=new URL(urlCheckout);
            if(url.protocol==="https:"&&(url.hostname==="infinitepay.io"||url.hostname.endsWith(".infinitepay.io")))checkoutBasico=urlCheckout;
          }catch(_){}
        }catch(checkoutError){
          console.error("FALHA AO RECUPERAR CHECKOUT NA CONSULTA POR CPF:",checkoutError?.message||String(checkoutError));
        }
      }
      await garantirTabelaRevisaoDocumentos(env);
      const revisoesPublicas=await env.DB.prepare(`
        SELECT v.id,v.document_type,v.status,v.reason,v.deadline_date
        FROM registration_document_reviews v
        WHERE v.registration_id=? AND v.id=(
          SELECT v2.id FROM registration_document_reviews v2
          WHERE v2.registration_id=v.registration_id AND v2.document_type=v.document_type
          ORDER BY v2.created_at DESC,v2.rowid DESC LIMIT 1
        )
        ORDER BY v.document_type
      `).bind(atleta.id).all();
      const documentosRevisao=(revisoesPublicas.results||[]).map(x=>({reviewId:x.id,tipo:x.document_type,status:x.status,motivo:x.reason||"",prazo:x.deadline_date||""}));
      return resposta({sucesso:true,dados:{
        autenticacaoNecessaria:true,dupla:Boolean(atleta.pair_id),categoria:atleta.category_name||"",percurso:categoria?.route_name||"",
        pagamento:pagamentoResumo,statusInscricao:atleta.pair_id?"PENDENTE":(atleta.registration_status||""),
        numeroInscricao:atleta.registration_number||"",numeroPlaca:atleta.plate_number==null?"":String(atleta.plate_number),
        checkoutUrl:checkoutBasico,periodoInscricaoAberto:periodo.aberto,inscricoesEncerradas:periodo.encerrado,vagasEsgotadas,documentosRevisao,
        mensagem:"Consulta realizada pelo CPF."
      }});
    }
    if(codigoAcesso && !(await validarCodigoAcessoRegistro(atleta,codigoAcesso)))return resposta({sucesso:false,mensagem:"Código de acesso inválido. Confira o código individual recebido ao concluir a inscrição."},403);
    let registros=[atleta];
    if(atleta.pair_id){
      const dupla=await env.DB.prepare("SELECT id,registration_number,plate_number,name,email,phone,birth_date,sex,state,city,pcd,team,category_name,payment_status,registration_status,amount_cents,pair_id,checkout_url,order_nsu FROM registrations WHERE event_id=? AND pair_id=? ORDER BY registration_number").bind(evento,atleta.pair_id).all();
      if(dupla.results?.length)registros=dupla.results;
    }
    const principal=atleta.pair_id?(registros.find(x=>String(x.registration_number||"").endsWith("-1"))||registros.find(x=>Number(x.amount_cents||0)>0)||atleta):atleta;
    const cadastroCompleto=Boolean(atleta.email&&atleta.phone&&atleta.birth_date&&atleta.sex&&atleta.state&&atleta.city);
    const isAtleta2=Boolean(atleta.pair_id&&String(atleta.registration_number||"").endsWith("-2"));
    const registroAtleta2=atleta.pair_id?registros.find(x=>String(x.registration_number||"").endsWith("-2")):null;
    const pagamentoIndividual=Boolean(registroAtleta2&&Number(registroAtleta2.amount_cents||0)>0);
    const duplaCompleta=Boolean(atleta.pair_id&&registros.length===2&&registros.every(x=>String(x.registration_status||"").toUpperCase()==="CONFIRMADO"));
    const pagamentoAtleta1Confirmado=String(principal.payment_status||"").toUpperCase()==="PAGO";
    if(isAtleta2&&pagamentoAtleta1Confirmado&&pagamentoIndividual&&String(atleta.payment_status||"").toUpperCase()!=="PAGO"&&periodo.aberto&&!vagasEsgotadas&&!atleta.checkout_url){
      try{
        const checkout=await criarCheckoutInfinitePayWorker(env,{
          numero:String(atleta.registration_number).split("-")[0],ref:atleta.id,orderSuffix:"A2",
          evento,nome:atleta.name,email:atleta.email,telefone:atleta.phone,
          valor:Number(atleta.amount_cents||0)/100,
          validUntil:validadeCheckoutEvento(eventoPeriodo.registration_end_date)
        });
        await env.DB.prepare("UPDATE registrations SET order_nsu=?,checkout_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=?").bind(checkout.order_nsu,checkout.url,atleta.id,evento).run();
        atleta.order_nsu=checkout.order_nsu;atleta.checkout_url=checkout.url;
      }catch(checkoutError){
        console.error("FALHA AO GERAR CHECKOUT DO ATLETA 2:",checkoutError?.message||String(checkoutError));
        return resposta({sucesso:false,mensagem:checkoutError?.message||"Não foi possível gerar o checkout do Atleta 2."},502);
      }
    }
    if(!atleta.pair_id&&String(atleta.payment_status||"").toUpperCase()==="PENDENTE"&&Number(atleta.amount_cents||0)>0&&periodo.aberto&&!vagasEsgotadas&&!String(atleta.checkout_url||"").trim()){
      try{
        // Na consulta autenticada por CPF + código, permite recuperar um checkout
        // que não foi criado ou salvo na tentativa inicial de inscrição.
        const checkout=await criarCheckoutInfinitePayWorker(env,{
          numero:String(atleta.registration_number).split("-")[0],ref:atleta.id,
          evento,nome:atleta.name,email:atleta.email,telefone:atleta.phone,
          valor:Number(atleta.amount_cents||0)/100,
          validUntil:validadeCheckoutEvento(eventoPeriodo.registration_end_date)
        });
        await env.DB.prepare("UPDATE registrations SET order_nsu=?,checkout_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND event_id=? AND payment_status='PENDENTE' AND (checkout_url IS NULL OR trim(checkout_url)='')").bind(checkout.order_nsu,checkout.url,atleta.id,evento).run();
        const atualizado=await env.DB.prepare("SELECT order_nsu,checkout_url FROM registrations WHERE id=? AND event_id=?").bind(atleta.id,evento).first();
        atleta.order_nsu=atualizado?.order_nsu||"";
        atleta.checkout_url=String(atualizado?.checkout_url||"");
      }catch(checkoutError){
        console.error("FALHA AO RECUPERAR CHECKOUT DA INSCRIÇÃO:",checkoutError?.message||String(checkoutError));
        return resposta({sucesso:false,mensagem:"Não foi possível gerar o checkout agora. Consulte novamente em alguns instantes."},502);
      }
    }
    const checkoutAtleta=isAtleta2?atleta:principal;
    const valorTotalDupla=atleta.pair_id?registros.reduce((s,x)=>s+Number(x.amount_cents||0),0)/100:Number(atleta.amount_cents||0)/100;
    const docs=documentosCategoria(categoria?.required_documents);
    if(Number(categoria?.is_local)===1&&!docs.includes("COMPROVANTE_RESIDENCIA"))docs.push("COMPROVANTE_RESIDENCIA");
    await garantirTabelaRevisaoDocumentos(env);
    const revisoesResult=await env.DB.prepare(`
      SELECT v.id,v.document_type,v.status,v.reason,v.deadline_date,d.file_name
      FROM registration_document_reviews v
      INNER JOIN registration_documents d ON d.id=v.document_id
      WHERE v.registration_id=? AND v.id=(
        SELECT v2.id FROM registration_document_reviews v2
        WHERE v2.registration_id=v.registration_id AND v2.document_type=v.document_type
        ORDER BY v2.created_at DESC,v2.rowid DESC LIMIT 1
      )
      ORDER BY v.document_type
    `).bind(atleta.id).all();
    const documentosRevisao=(revisoesResult.results||[]).map(x=>({reviewId:x.id,tipo:x.document_type,status:x.status,motivo:x.reason||"",prazo:x.deadline_date||"",nomeArquivo:x.file_name||""}));
    return resposta({sucesso:true,dados:{
      dupla:Boolean(atleta.pair_id),categoria:atleta.category_name||"",percurso:categoria?.route_name||"",pagamento:atleta.payment_status||"",
      statusInscricao:atleta.pair_id?(duplaCompleta?"CONFIRMADO":"PENDENTE"):(atleta.registration_status||""),duplaCompleta,
      checkoutUrl:periodo.aberto&&!vagasEsgotadas&&String(checkoutAtleta.checkout_url||"").startsWith("https://checkout.infinitepay.io/")?checkoutAtleta.checkout_url:"",
      periodoInscricaoAberto:periodo.aberto,inscricoesEncerradas:periodo.encerrado,vagasEsgotadas,
      atletaConsultadoNumero:atleta.registration_number,isAtleta2,cadastroCompleto,
      // O formulário do Atleta 2 depende da conclusão dos dados cadastrais,
      // não da situação financeira da dupla. Pagamento e cadastro são etapas distintas.
      precisaCompletarCadastro:isAtleta2&&!cadastroCompleto,
      statusInscricaoAtleta:atleta.registration_status||"PENDENTE",
      aguardandoPagamentoAtleta1:isAtleta2&&!pagamentoAtleta1Confirmado,pagamentoAtleta1:principal.payment_status||"",pagamentoIndividual,
      opcaoPagamentoSelecionada:Boolean(principal.order_nsu||principal.checkout_url),
      opcaoPagamentoAlteravel:Boolean(principal.order_nsu&&!/(?:DUPLA|A1)$/.test(String(principal.order_nsu||""))),
      valorTotalDupla,
      documentosObrigatorios:docs,documentosRevisao,
      atletas:[{nome:atleta.name||"",numeroInscricao:atleta.registration_number||"",numeroPlaca:atleta.plate_number==null?"":String(atleta.plate_number),pagamento:atleta.payment_status||"",statusInscricao:atleta.registration_status||""}]
    }});
  }catch(erro){console.error("ERRO NA CONSULTA PÚBLICA:",erro?.message||String(erro));return resposta({sucesso:false,mensagem:"Não foi possível consultar a inscrição. Tente novamente."},500);}
}



/* =====================================================
   REVISÃO DE DOCUMENTOS DE INSCRIÇÃO
   ===================================================== */
async function garantirTabelaRevisaoDocumentos(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS registration_document_reviews (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL UNIQUE,
    event_id TEXT NOT NULL,
    registration_id TEXT NOT NULL,
    document_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDENTE',
    reason TEXT,
    deadline_date TEXT,
    reviewed_by_id TEXT,
    reviewed_by_name TEXT,
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_registration_document_reviews_event_status ON registration_document_reviews(event_id,status,created_at)").run();
  // Migra anexos já existentes para a fila, sem alterar nem excluir arquivos.
  await env.DB.prepare(`
    INSERT OR IGNORE INTO registration_document_reviews
      (id,document_id,event_id,registration_id,document_type,status)
    SELECT 'DREV-' || upper(hex(randomblob(16))),d.id,r.event_id,d.registration_id,
      CASE WHEN instr(d.file_name,' - ')>0 THEN upper(substr(d.file_name,1,instr(d.file_name,' - ')-1)) ELSE 'ANEXO' END,
      'PENDENTE'
    FROM registration_documents d
    INNER JOIN registrations r ON r.id=d.registration_id
    WHERE d.object_key LIKE 'drive:%'
  `).run();
}
async function registrarDocumentoNaFila(env, documentoId, evento, inscricaoId, tipo) {
  await garantirTabelaRevisaoDocumentos(env);
  await env.DB.prepare(`
    INSERT OR IGNORE INTO registration_document_reviews
      (id,document_id,event_id,registration_id,document_type,status)
    VALUES (?,?,?,?,?,'PENDENTE')
  `).bind('DREV-'+crypto.randomUUID().toUpperCase(),documentoId,evento,inscricaoId,String(tipo||'ANEXO').toUpperCase()).run();
}
function hojeFortalezaDocumento_() {
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Fortaleza',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
}
function prazoReenvioDocumento_(fimInscricoes, hoje=hojeFortalezaDocumento_()) {
  const encerramento=String(fimInscricoes||'').slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(encerramento)) throw new Error('O evento não possui uma data válida de encerramento das inscrições.');
  const [ano,mes,dia]=encerramento.split('-').map(Number);
  const corteDate=new Date(Date.UTC(ano,mes-1,dia-5));
  const corte=corteDate.toISOString().slice(0,10);
  return hoje < corte ? corte : encerramento;
}
async function notificarRevisaoDocumento_(env, dados) {
  if(!env.GAS_WEBAPP_URL || !env.GAS_UPLOAD_SECRET || !dados.email) return {enviado:false};
  const upstream=await fetch(env.GAS_WEBAPP_URL,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({
    action:'emailRevisaoDocumentoWorker',internalSecret:env.GAS_UPLOAD_SECRET,dados
  }),redirect:'follow'});
  const raw=await upstream.text();let result={};try{result=JSON.parse(raw);}catch(_){}
  if(!upstream.ok||!result.sucesso) throw new Error(result.mensagem||'Não foi possível enviar o aviso por e-mail.');
  return {enviado:true};
}
async function gerenciarRevisaoDocumentos(request, env) {
  const body=await request.json().catch(()=>({}));
  const admin=await validarSessao(body.token,env);
  if(!admin)return resposta({sucesso:false,mensagem:'Sessão inválida ou expirada.'},401);
  const evento=String(body.evento||'').trim().toUpperCase();
  if(!evento)return resposta({sucesso:false,mensagem:'Selecione um evento.'},400);
  if(!(await acessoEventoPermitido(admin,evento,env)))return resposta({sucesso:false,mensagem:'Você não possui acesso a este evento.'},403);
  await garantirTabelaRevisaoDocumentos(env);
  const action=String(body.action||'listar').toLowerCase();
  if(action==='listar'){
    const rows=await env.DB.prepare(`
      SELECT v.id AS review_id,v.document_id,v.registration_id,v.document_type,v.status,v.reason,v.deadline_date,
        v.reviewed_by_name,v.reviewed_at,v.created_at,d.file_name,d.object_key,d.content_type,
        r.registration_number,r.name AS athlete_name,r.email,r.category_name
      FROM registration_document_reviews v
      INNER JOIN registration_documents d ON d.id=v.document_id
      INNER JOIN registrations r ON r.id=v.registration_id
      WHERE v.event_id=?
      ORDER BY CASE v.status WHEN 'PENDENTE' THEN 0 WHEN 'RECUSADO' THEN 1 ELSE 2 END,v.created_at ASC
    `).bind(evento).all();
    return resposta({sucesso:true,dados:{documentos:(rows.results||[]).map(x=>({
      reviewId:x.review_id,documentId:x.document_id,registrationId:x.registration_id,
      tipo:x.document_type,status:x.status,motivo:x.reason||'',prazo:x.deadline_date||'',
      revisadoPor:x.reviewed_by_name||'',revisadoEm:x.reviewed_at||'',enviadoEm:x.created_at||'',
      nomeArquivo:x.file_name||'',fileId:String(x.object_key||'').startsWith('drive:')?String(x.object_key).slice(6):'',
      mimeType:x.content_type||'',numeroInscricao:x.registration_number||'',atleta:x.athlete_name||'',
      email:x.email||'',categoria:x.category_name||''
    }))}});
  }
  const reviewId=String(body.reviewId||'').trim();
  if(!reviewId)return resposta({sucesso:false,mensagem:'Documento inválido.'},400);
  const item=await env.DB.prepare(`
    SELECT v.*,d.file_name,d.object_key,r.registration_number,r.name,r.email,r.category_name
    FROM registration_document_reviews v
    INNER JOIN registration_documents d ON d.id=v.document_id
    INNER JOIN registrations r ON r.id=v.registration_id
    WHERE v.id=? AND v.event_id=? LIMIT 1
  `).bind(reviewId,evento).first();
  if(!item)return resposta({sucesso:false,mensagem:'Documento não encontrado.'},404);
  if(item.status!=='PENDENTE')return resposta({sucesso:false,mensagem:'Este documento já foi analisado ou substituído. Atualize a fila.'},409);
  if(action==='aprovar'||action==='aprovar_documento'){
    await env.DB.prepare("UPDATE registration_document_reviews SET status='APROVADO',reason=NULL,deadline_date=NULL,reviewed_by_id=?,reviewed_by_name=?,reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDENTE'").bind(admin.id,admin.name||admin.email||'Administrador',reviewId).run();
  } else if(action==='recusar'||action==='recusar_documento'){
    const motivo=String(body.motivo||'').trim();
    if(motivo.length<5||motivo.length>1000)return resposta({sucesso:false,mensagem:'Informe um motivo de recusa com pelo menos 5 caracteres.'},400);
    const eventInfo=await env.DB.prepare("SELECT registration_end_date FROM events WHERE id=? LIMIT 1").bind(evento).first();
    let prazo;try{prazo=prazoReenvioDocumento_(eventInfo?.registration_end_date);}catch(e){return resposta({sucesso:false,mensagem:e.message},409);}
    await env.DB.prepare("UPDATE registration_document_reviews SET status='RECUSADO',reason=?,deadline_date=?,reviewed_by_id=?,reviewed_by_name=?,reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDENTE'").bind(motivo,prazo,admin.id,admin.name||admin.email||'Administrador',reviewId).run();
    let notificacaoEnviada=false;
    try {
      const aviso=await notificarRevisaoDocumento_(env,{nome:item.name,email:item.email,evento,numeroInscricao:item.registration_number,categoria:item.category_name,tipoDocumento:item.document_type,motivo,prazo});
      notificacaoEnviada=aviso.enviado===true;
    } catch(error) {
      console.error('Falha ao notificar recusa documental:',error?.message||String(error));
      return resposta({sucesso:true,mensagem:'Documento recusado e prazo registrado, mas o aviso por e-mail não foi enviado. Verifique a integração de e-mail.',dados:{prazo,notificacaoEnviada:false}});
    }
    return resposta({sucesso:true,mensagem:notificacaoEnviada?'Documento recusado. O atleta foi avisado por e-mail.':'Documento recusado e prazo registrado. O atleta não possui e-mail cadastrado.',dados:{prazo,notificacaoEnviada}});
  } else return resposta({sucesso:false,mensagem:'Ação de revisão inválida.'},400);
  if(action==='aprovar'||action==='aprovar_documento'){
    try{await notificarRevisaoDocumento_(env,{nome:item.name,email:item.email,evento,numeroInscricao:item.registration_number,categoria:item.category_name,tipoDocumento:item.document_type,aprovado:true});}
    catch(error){console.error('Falha ao notificar aprovação documental:',error?.message||String(error));}
  }
  return resposta({sucesso:true,mensagem:action==='aprovar'?'Documento aprovado.':'Revisão atualizada.'});
}
async function reenviarDocumentoRecusadoPublico(request, env) {
  const body=await request.json().catch(()=>({}));
  const evento=String(body.evento||'').trim().toUpperCase();
  const cpf=String(body.cpf||'').replace(/\D/g,'');
  const reviewId=String(body.reviewId||'').trim();
  const fileName=String(body.nome||'').trim();
  const mimeType=String(body.mimeType||'').toLowerCase();
  const base64=String(body.arquivoBase64||'').trim();
  if(!evento||!/^\d{11}$/.test(cpf)||!validarCpfWorker(cpf)||!reviewId)return resposta({sucesso:false,mensagem:'Informe um CPF válido e selecione o documento recusado.'},400);
  const registro=await env.DB.prepare("SELECT id,registration_number,name,cpf,cpf_normalized,email FROM registrations WHERE event_id=? AND cpf_normalized=? LIMIT 1").bind(evento,cpf).first();
  if(!registro)return resposta({sucesso:false,mensagem:'Não localizamos uma inscrição com este CPF.'},404);
  await garantirTabelaRevisaoDocumentos(env);
  const review=await env.DB.prepare("SELECT * FROM registration_document_reviews WHERE id=? AND event_id=? AND registration_id=? LIMIT 1").bind(reviewId,evento,registro.id).first();
  if(!review||review.status!=='RECUSADO')return resposta({sucesso:false,mensagem:'Este documento não está aguardando reenvio.'},409);
  const hoje=hojeFortalezaDocumento_();
  if(!review.deadline_date||hoje>String(review.deadline_date))return resposta({sucesso:false,mensagem:'O prazo para reenvio deste documento terminou. Entre em contato com a organização.'},409);
  if(!fileName||fileName.length>180||!new Set(['application/pdf','image/jpeg','image/png','image/webp']).has(mimeType))return resposta({sucesso:false,mensagem:'Envie um arquivo PDF, JPG, PNG ou WEBP.'},400);
  if(!base64||base64.length>7*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(base64))return resposta({sucesso:false,mensagem:'Arquivo vazio ou maior que 5 MB.'},400);
  let binary;try{binary=atob(base64);}catch(_){return resposta({sucesso:false,mensagem:'Arquivo inválido.'},400);}
  if(!binary.length||binary.length>5*1024*1024)return resposta({sucesso:false,mensagem:'O arquivo deve ter no máximo 5 MB.'},400);
  const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
  const starts=a=>a.every((v,i)=>bytes[i]===v);
  const valid=mimeType==='application/pdf'?starts([0x25,0x50,0x44,0x46,0x2D]):mimeType==='image/jpeg'?starts([0xFF,0xD8,0xFF]):mimeType==='image/png'?starts([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A]):bytes.length>=12&&starts([0x52,0x49,0x46,0x46])&&bytes[8]===0x57&&bytes[9]===0x45&&bytes[10]===0x42&&bytes[11]===0x50;
  if(!valid)return resposta({sucesso:false,mensagem:'O conteúdo do arquivo não corresponde ao formato informado.'},400);
  try{
    const salvo=await uploadDocumentoInscricaoDrive(env,{evento,nome:fileName,mimeType,arquivoBase64:base64,tipo:review.document_type,nomeAtleta:registro.name,cpf:registro.cpf_normalized},registro.registration_number);
    const documentId='RDOC-'+crypto.randomUUID().toUpperCase();
    await env.DB.prepare("INSERT INTO registration_documents(id,registration_id,file_name,object_key,content_type) VALUES(?,?,?,?,?)").bind(documentId,registro.id,String(salvo.nome||fileName),'drive:'+salvo.fileId,String(salvo.mimeType||mimeType)).run();
    await registrarDocumentoNaFila(env,documentId,evento,registro.id,review.document_type);
    return resposta({sucesso:true,mensagem:'Documento reenviado e encaminhado para nova análise.'});
  }catch(error){console.error('ERRO AO RECEBER REENVIO DE DOCUMENTO:',error?.message||String(error));return resposta({sucesso:false,mensagem:error?.message||'Não foi possível reenviar o documento.'},502);}
}



async function iniciarBackupD1(env, origem, ctx) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS d1_backup_runs (
    id TEXT PRIMARY KEY, status TEXT NOT NULL, origin TEXT NOT NULL,
    file_name TEXT, size_bytes INTEGER, drive_file_id TEXT, drive_url TEXT,
    error_message TEXT, started_at TEXT NOT NULL, finished_at TEXT
  )`).run();
  const id=crypto.randomUUID(), startedAt=new Date().toISOString();
  await env.DB.prepare("INSERT INTO d1_backup_runs (id,status,origin,started_at) VALUES (?,?,?,?)")
    .bind(id,"INICIADO",origem,startedAt).run();
  ctx.waitUntil((async()=>{
    try{
      const result=await executarBackupD1NoDrive(env,origem);
      await env.DB.prepare("UPDATE d1_backup_runs SET status='SUCESSO',file_name=?,size_bytes=?,drive_file_id=?,drive_url=?,finished_at=? WHERE id=?")
        .bind(result.fileName,result.sizeBytes,result.driveFileId,result.driveUrl,new Date().toISOString(),id).run();
    }catch(error){
      const message=String(error?.message||error).slice(0,1500);
      console.error("FALHA NO BACKUP D1",id,message);
      await env.DB.prepare("UPDATE d1_backup_runs SET status='FALHA',error_message=?,finished_at=? WHERE id=?")
        .bind(message,new Date().toISOString(),id).run().catch(dbError=>console.error("Falha ao registrar erro do backup",dbError?.message||String(dbError)));
    }
  })());
  return {id,status:"INICIADO",startedAt};
}

async function consultarBackupsD1(request,env){
  const denied=await validarAdministradorPrincipalRequisicao(request,env);
  if(denied)return denied;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS d1_backup_runs (
    id TEXT PRIMARY KEY, status TEXT NOT NULL, origin TEXT NOT NULL,
    file_name TEXT, size_bytes INTEGER, drive_file_id TEXT, drive_url TEXT,
    error_message TEXT, started_at TEXT NOT NULL, finished_at TEXT
  )`).run();
  const rows=await env.DB.prepare("SELECT id,status,origin,file_name,size_bytes,drive_url,error_message,started_at,finished_at FROM d1_backup_runs ORDER BY started_at DESC LIMIT 10").all();
  return resposta({sucesso:true,dados:{backups:rows.results||[]}});
}

async function executarBackupD1NoDrive(env, origem = "automatico") {
 const accountId=String(env.CLOUDFLARE_ACCOUNT_ID||"").trim(), databaseId=String(env.D1_DATABASE_ID||"").trim();
 const apiToken=String(env.CLOUDFLARE_API_TOKEN||"").trim(), gasUrl=String(env.GAS_WEBAPP_URL||"").trim(), gasSecret=String(env.GAS_UPLOAD_SECRET||"").trim();
 if(!accountId||!databaseId||!apiToken||!gasUrl||!gasSecret) throw new Error("Backup não configurado: configure CLOUDFLARE_ACCOUNT_ID, D1_DATABASE_ID, CLOUDFLARE_API_TOKEN, GAS_WEBAPP_URL e GAS_UPLOAD_SECRET.");
 const endpoint="https://api.cloudflare.com/client/v4/accounts/"+encodeURIComponent(accountId)+"/d1/database/"+encodeURIComponent(databaseId)+"/export";
 const headers={"Authorization":"Bearer "+apiToken,"Content-Type":"application/json"};
 let response=await fetch(endpoint,{method:"POST",headers,body:JSON.stringify({output_format:"polling",dump_options:{compatibility:"d1"}})});
 let payload=await response.json().catch(()=>({}));
 if(!response.ok||!payload.success||!payload.result) throw new Error("Cloudflare não iniciou exportação D1: "+JSON.stringify(payload.errors||payload));
 let bookmark=payload.result.at_bookmark||"", result=payload.result, deadline=Date.now()+9*60*1000;
 while(result.status!=="complete"&&result.status!=="error"){
  if(Date.now()>=deadline) throw new Error("Exportação D1 excedeu o limite de espera; nenhum arquivo foi enviado ao Drive.");
  await new Promise(resolve=>setTimeout(resolve,1500));
  response=await fetch(endpoint,{method:"POST",headers,body:JSON.stringify({output_format:"polling",current_bookmark:bookmark,dump_options:{compatibility:"d1"}})});
  payload=await response.json().catch(()=>({}));
  if(!response.ok||!payload.success||!payload.result) throw new Error("Falha ao consultar exportação D1: "+JSON.stringify(payload.errors||payload));
  result=payload.result; bookmark=result.at_bookmark||bookmark;
 }
 if(result.status!=="complete"||!result.result?.signed_url) throw new Error("Exportação D1 falhou: "+String(result.error||"erro não informado"));
 const download=await fetch(result.result.signed_url);
 if(!download.ok) throw new Error("Falha ao baixar SQL exportado (HTTP "+download.status+").");
 const sql=await download.text(), bytes=new TextEncoder().encode(sql).length;
 if(bytes<100||!/CREATE TABLE/i.test(sql)) throw new Error("SQL exportado vazio ou sem estrutura de tabelas.");
 if(bytes>30*1024*1024) throw new Error("Backup maior que 30 MB. Envio interrompido para evitar arquivo incompleto.");
 const now=new Date(), fileName="itaitinga-mtb-d1-"+now.toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z")+".sql";
 const upload=await fetch(gasUrl,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify({action:"saveD1BackupWorker",internalSecret:gasSecret,fileName,sql,source:origem,generatedAt:now.toISOString(),sizeBytes:bytes}),redirect:"follow"});
 const saved=await upload.json().catch(()=>({}));
 if(!upload.ok||!saved.sucesso||!saved.dados?.fileId) throw new Error("Google Drive não confirmou o armazenamento: "+String(saved.mensagem||"resposta inválida"));
 console.log("BACKUP D1 CONCLUÍDO",JSON.stringify({origem,fileName,bytes,fileId:saved.dados.fileId}));
 return {fileName,sizeBytes:bytes,driveFileId:saved.dados.fileId,driveUrl:saved.dados.url||""};
}

export default {

  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin");
    const aplicarCors = (response) => {
      const headers = new Headers(response.headers);
      if (origin && ALLOWED_ORIGINS.has(origin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
        headers.set("Access-Control-Expose-Headers", "Content-Disposition");
      }
      const vary = headers.get("Vary");
      if (!vary) headers.set("Vary", "Origin");
      else if (!vary.split(",").some(value => value.trim().toLowerCase() === "origin")) headers.set("Vary", vary + ", Origin");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    };

    if (request.method === "OPTIONS") {
      return aplicarCors(new Response(null, { status: 204, headers: CORS_HEADERS }));
    }

    const response = await (async () => {
      const url = new URL(request.url);
      try {
      if (url.pathname.startsWith("/admin/") || url.pathname.startsWith("/checklist/")) {
        await garantirColunaAcessoRetiradaKits(env);
        const rotasPermitidasPerfilKits = new Set([
          "/admin/login", "/admin/logout", "/admin/me",
          "/admin/kit-pickups", "/admin/kit-pickup-photo",
          "/admin/kit-pickup-offline-auth", "/admin/kit-pickups-offline-sync"
        ]);
        if (!rotasPermitidasPerfilKits.has(url.pathname)) {
          const bodyAcesso = await request.clone().json().catch(() => ({}));
          const authHeader = String(request.headers.get("Authorization") || "");
          const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
          const tokenAcesso = String(bodyAcesso.token || url.searchParams.get("token") || bearer || "");
          if (tokenAcesso) {
            const adminAcesso = await validarSessao(tokenAcesso, env);
            if (adminAcesso && Number(adminAcesso.kit_pickup_only || 0) === 1) {
              return resposta({ sucesso: false, mensagem: "Seu perfil possui acesso exclusivo à retirada de kits." }, 403);
            }
          }
        }
      }

      if (url.pathname === "/public/assistant" && request.method === "POST") {
        const limiteAssistente = await verificarLimiteApiPublica(request, env, "assistant-chat", 12, 60000, 300000);
        if (limiteAssistente) return limiteAssistente;
        return await responderAssistentePublico(request, env);
      }

      if (url.pathname === "/public/event" && request.method === "GET") {
        const evento = String(url.searchParams.get("evento") || "").trim().toUpperCase();
        if (!evento || evento.length > 100) return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);
        const eventoAtivo = await env.DB.prepare("SELECT id, name, start_date, registration_end_date, event_date, maps_url, whatsapp_group_url FROM events WHERE id = ? AND active = 1 LIMIT 1").bind(evento).first();
        if (!eventoAtivo) return resposta({ sucesso: false, mensagem: "Evento não encontrado ou inativo." }, 404);
        return resposta({ sucesso: true, dados: { evento: eventoAtivo } });
      }

      if (url.pathname === "/public/routes" && request.method === "GET") {
        const evento=String(url.searchParams.get("evento")||"").trim().toUpperCase();
        if(!evento||evento.length>100) return resposta({sucesso:false,mensagem:"Evento inválido."},400);
        const existe=await env.DB.prepare("SELECT id FROM events WHERE id=? AND active=1 LIMIT 1").bind(evento).first();
        if(!existe) return resposta({sucesso:false,mensagem:"Evento não encontrado ou inativo."},404);
        const result=await env.DB.prepare("SELECT r.id,r.name,r.distance_km,r.elevation_m,r.description,r.map_url,r.image_url,r.gpx_object_key,r.gpx_file_name,GROUP_CONCAT(c.name, ', ') AS categories FROM routes r LEFT JOIN categories c ON c.route_id=r.id AND c.event_id=r.event_id AND c.active=1 WHERE r.event_id=? AND r.active=1 GROUP BY r.id ORDER BY r.sort_order,r.name COLLATE NOCASE").bind(evento).all();
        const percursos=(result.results||[]).map(r=>({id:r.id,nome:r.name,distanciaKm:r.distance_km==null?null:Number(r.distance_km),altimetriaM:r.elevation_m==null?null:Number(r.elevation_m),descricao:r.description||"",mapaUrl:r.map_url||"",imagemUrl:r.image_url||"",nomeArquivoGpx:r.gpx_file_name||"",categorias:r.categories||"",possuiGpx:Boolean(r.gpx_object_key)}));
        return resposta({sucesso:true,dados:{evento,percursos}});
      }
      if (url.pathname === "/public/categories" && request.method === "GET") {
        await garantirColunaIdadeMinimaCategorias(env);
        const evento = String(url.searchParams.get("evento") || "").trim().toUpperCase();
        if (!evento || evento.length > 100) return resposta({ sucesso: false, mensagem: "Evento inválido." }, 400);
        await garantirLimitesInscricoesSchema(env);
        const eventoAtivo = await env.DB.prepare("SELECT id, event_date, max_registrations FROM events WHERE id = ? AND active = 1 LIMIT 1").bind(evento).first();
        if (!eventoAtivo) return resposta({ sucesso: false, mensagem: "Evento não encontrado ou inativo." }, 404);

        const partesHoje = new Intl.DateTimeFormat("en-US", {
          timeZone: "America/Fortaleza",
          year: "numeric",
          month: "2-digit",
          day: "2-digit"
        }).formatToParts(new Date());
        const hojeFortaleza =
          `${partesHoje.find(p => p.type === "year").value}-` +
          `${partesHoje.find(p => p.type === "month").value}-` +
          `${partesHoje.find(p => p.type === "day").value}`;

        const [result, lote] = await Promise.all([
          env.DB.prepare(`
            SELECT c.id, c.name, c.min_age, c.max_age, c.max_registrations, c.is_local, c.participation_type, c.composition, c.required_documents, c.route_id,
                   r.name AS route_name, r.distance_km AS route_distance_km
            FROM categories c
            LEFT JOIN routes r ON r.id = c.route_id AND r.event_id = c.event_id AND r.active = 1
            WHERE c.event_id = ? AND c.active = 1
            ORDER BY c.name COLLATE NOCASE
          `).bind(evento).all(),
          env.DB.prepare(`
            SELECT id, name, general_amount_cents, local_amount_cents, double_amount_cents, amount_cents
            FROM batches
            WHERE event_id = ? AND active = 1
              AND date(start_date) <= date(?)
              AND date(end_date) >= date(?)
            ORDER BY date(start_date) DESC, created_at DESC
            LIMIT 1
          `).bind(evento, hojeFortaleza, hojeFortaleza).first()
        ]);

        const categorias = [];
        for (const c of (result.results || [])) {
          const isTeam = String(c.participation_type || "INDIVIDUAL") === "DUPLA";
          const isLocal = Number(c.is_local) === 1;
          let tabelaPreco = lote;
          if (lote && c.route_id) {
            tabelaPreco = await env.DB.prepare(`
              SELECT general_amount_cents,local_amount_cents,double_amount_cents
              FROM batch_route_prices WHERE batch_id=? AND route_id=? AND event_id=? LIMIT 1
            `).bind(lote.id,c.route_id,evento).first();
          }
          const valorCentavos = isTeam
            ? Number(tabelaPreco?.double_amount_cents ?? tabelaPreco?.general_amount_cents ?? 0)
            : (isLocal
                ? Number(tabelaPreco?.local_amount_cents ?? tabelaPreco?.general_amount_cents ?? 0)
                : Number(tabelaPreco?.general_amount_cents ?? 0));

          const ocupacaoCategoria = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM registrations WHERE event_id=? AND category_id=? AND pair_id IS NULL AND UPPER(COALESCE(payment_status,''))='PAGO' AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA')) + (SELECT COUNT(DISTINCT pair_id) * 2 FROM registrations WHERE event_id=? AND category_id=? AND pair_id IS NOT NULL AND UPPER(COALESCE(payment_status,''))='PAGO' AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA')) AS total`).bind(evento,c.id,evento,c.id).first();
          categorias.push({
            id: c.id,
            registrationLimit: c.max_registrations == null ? null : Number(c.max_registrations),
            registeredCount: Number(ocupacaoCategoria?.total || 0),
            availableSlots: c.max_registrations == null ? null : Math.max(0, Number(c.max_registrations) - Number(ocupacaoCategoria?.total || 0)),
            full: c.max_registrations != null && Number(ocupacaoCategoria?.total || 0) >= Number(c.max_registrations),
            name: c.name,
            routeId: c.route_id || "",
            routeName: c.route_name || "",
            routeDistanceKm: c.route_distance_km == null ? null : Number(c.route_distance_km),
            type: isTeam ? "Dupla (2 atletas)" : "Individual",
            isTeam,
            participationType: c.participation_type || "INDIVIDUAL",
            composition: c.composition || "LIVRE",
            isLocal,
            minAge: c.min_age == null ? null : Number(c.min_age),
            maxAge: c.max_age == null ? null : Number(c.max_age),
            requiredDocuments: (() => {
              const docs = documentosCategoria(c.required_documents);
              if (Number(c.is_local) === 1 && !docs.includes("COMPROVANTE_RESIDENCIA")) docs.push("COMPROVANTE_RESIDENCIA");
              return docs;
            })(),
            price: valorCentavos > 0 ? valorCentavos / 100 : null,
            description: [isTeam ? "Inscrição conjunta para dois atletas" : "Categoria individual",
              c.route_name ? "Percurso: " + c.route_name + (c.route_distance_km ? " • " + Number(c.route_distance_km) + " km" : "") : ""].filter(Boolean).join(" • ")
          });
        }
        const ocupacaoGeral = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM registrations WHERE event_id=? AND pair_id IS NULL AND UPPER(COALESCE(payment_status,''))='PAGO' AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA')) + (SELECT COUNT(DISTINCT pair_id) * 2 FROM registrations WHERE event_id=? AND pair_id IS NOT NULL AND UPPER(COALESCE(payment_status,''))='PAGO' AND UPPER(COALESCE(registration_status,'')) NOT IN ('CANCELADO','CANCELADA')) AS total`).bind(evento,evento).first();
        const inscritosGeral = Number(ocupacaoGeral?.total || 0);
        const limiteGeralAtual = eventoAtivo.max_registrations == null ? null : Number(eventoAtivo.max_registrations);
        return resposta({ sucesso: true, dados: { evento, eventDate: eventoAtivo.event_date || null, registrationLimit: limiteGeralAtual, registeredCount: inscritosGeral, availableSlots: limiteGeralAtual == null ? null : Math.max(0, limiteGeralAtual - inscritosGeral), full: limiteGeralAtual != null && inscritosGeral >= limiteGeralAtual, categorias } });
      }

      if (url.pathname === "/admin/security-blocks" && request.method === "POST") {
        return await consultarRelatorioBloqueiosSeguranca(request, env);
      }

      if (url.pathname === "/admin/database-backup" && request.method === "POST") {
        const denied = await validarAdministradorPrincipalRequisicao(request, env);
        if (denied) return denied;
        const job = await iniciarBackupD1(env, "manual", ctx);
        return resposta({ sucesso: true, mensagem: "Backup iniciado. Você pode acompanhar o resultado nesta tela.", dados: job }, 202);
      }

      if (url.pathname === "/admin/database-backup/status" && request.method === "POST") {
        return await consultarBackupsD1(request, env);
      }

      if (url.pathname === "/health" && request.method === "GET") {

        const resultado = await env.DB.prepare(`

          SELECT COUNT(*) AS total FROM events

        `).first();



        return resposta({

          sucesso: true,

          mensagem: "API conectada ao Cloudflare D1",

          banco: "conectado",

          eventos_cadastrados: resultado.total

        });

      }



      if (url.pathname === "/admin/login" && request.method === "POST") {

        return await fazerLogin(request, env);

      }



      if (url.pathname === "/admin/logout" && request.method === "POST") {

        return await fazerLogout(request, env);

      }



      if (url.pathname === "/admin/me" && request.method === "POST") {

        return await verificarSessao(request, env);

      }

      if (url.pathname === "/admin/users" && request.method === "POST") {
        return await gerenciarUsuarios(request, env);
      }
      if (url.pathname === "/admin/kit-pickup-offline-auth" && request.method === "POST") {
        return await emitirAutorizacaoOfflineKits(request,env);
      }
      if (url.pathname === "/admin/kit-pickups-offline-sync" && request.method === "POST") {
        return await sincronizarRetiradaOfflineKits(request,env);
      }
      if (url.pathname === "/admin/kit-pickups" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await gerenciarRetiradaKits(request, env);
      }
      if (url.pathname === "/admin/kit-pickup-photo" && request.method === "POST") {
        return await obterFotoRetiradaKit(request, env);
      }

      if (url.pathname === "/admin/checklists" && request.method === "POST") {
        const acessoPrincipal = await validarAdministradorPrincipalRequisicao(request, env);
        if (acessoPrincipal) return acessoPrincipal;
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await gerenciarChecklists(request, env);
      }
      if (url.pathname === "/checklist/api" && request.method === "POST") {
        return await gerenciarExecucaoChecklist(request, env);
      }
      if (url.pathname === "/checklist/file" && request.method === "POST") {
        return await obterAnexoChecklist(request, env);
      }

      if (url.pathname === "/admin/events" && request.method === "POST") {
        return await gerenciarEventos(request, env);
      }




      if (url.pathname === "/admin/attachments/reconcile" && request.method === "POST") {
        const acessoPrincipal = await validarAdministradorPrincipalRequisicao(request, env);
        if (acessoPrincipal) return acessoPrincipal;
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        const body = await request.json().catch(() => ({}));
        const evento = String(body.evento || "").trim().toUpperCase();
        try {
          const report = await reconcileAttachmentsForProduction(env, evento);
          return resposta({ sucesso: true, dados: report });
        } catch (erro) {
          console.error("ERRO NA RECONCILIAÇÃO DE ANEXOS:", erro?.message || String(erro));
          const mensagem = String(erro?.message || "Não foi possível executar a reconciliação de anexos.");
          const status = /somente no Worker PRODUCAO|não configurado|não configurada|inválida|incompatível|não foi possível validar o schema/i.test(mensagem) ? 503 : 502;
          return resposta({ sucesso: false, mensagem }, status);
        }
      }

      if (url.pathname === "/admin/document-reviews" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await gerenciarRevisaoDocumentos(request, env);
      }
      if (url.pathname === "/public/registration-document-resubmit" && request.method === "POST") {
        const limitePublico = await verificarLimiteApiPublica(request, env, "registration-document-resubmit", 5, 600000, 900000);
        if (limitePublico) return limitePublico;
        return await reenviarDocumentoRecusadoPublico(request, env);
      }

      if (url.pathname === "/admin/dashboard" && request.method === "POST") {

        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await obterDashboard(request, env);

      }



      if (url.pathname === "/public/registration-check" && request.method === "POST") {
        const tempos = {};
        let inicio = performance.now();
        inicio = performance.now();
        const limitePublico = await verificarLimiteApiPublica(request, env, "registration-check", 8, 60000, 300000);
        tempos.rate_limit = performance.now() - inicio;
        if (limitePublico) return adicionarServerTimingDiagnostico(limitePublico, tempos);
        inicio = performance.now();
        const resultado = await verificarCadastroCpfPublico(request, env);
        tempos.cpf_d1 = performance.now() - inicio;
        return adicionarServerTimingDiagnostico(resultado, tempos);
      }

      if (url.pathname === "/public/registration-lookup" && request.method === "POST") {
        const tempos = {};
        let inicio = performance.now();
        inicio = performance.now();
        const limiteConsulta = await verificarLimiteConsultaCpf(request, env);
        tempos.rate_limit = performance.now() - inicio;
        if (limiteConsulta) return adicionarServerTimingDiagnostico(limiteConsulta, tempos);
        inicio = performance.now();
        const resultado = await consultarInscricaoPublica(request, env);
        tempos.consulta = performance.now() - inicio;
        return adicionarServerTimingDiagnostico(resultado, tempos);
      }

      if (url.pathname === "/public/registration-payment-option" && request.method === "POST") {
        const limitePublico = await verificarLimiteApiPublica(request, env, "registration-payment-option", 8, 300000, 600000);
        if (limitePublico) return limitePublico;
        return await escolherPagamentoDuplaPublico(request, env);
      }
      if (url.pathname === "/public/registration-complete" && request.method === "POST") {
        const limitePublico = await verificarLimiteApiPublica(request, env, "registration-complete", 8, 600000, 600000);
        if (limitePublico) return limitePublico;
        return await completarCadastroAtletaDuplaPublico(request, env);
      }

      if (url.pathname === "/public/registration-status" && request.method === "POST") {
        const limitePublico = await verificarLimiteApiPublica(request, env, "registration-status", 20, 300000, 300000);
        if (limitePublico) return limitePublico;
        return await consultarStatusPorReferenciaPublica(request, env);
      }

      if (url.pathname === "/public/registrations" && request.method === "POST") {
        const tempos = {};
        let inicio = performance.now();
        inicio = performance.now();
        const limitePublico = await verificarLimiteApiPublica(request, env, "registrations", 5, 600000, 900000);
        tempos.rate_limit = performance.now() - inicio;
        if (limitePublico) return adicionarServerTimingDiagnostico(limitePublico, tempos);
        inicio = performance.now();
        const resultado = await cadastrarInscricaoD1(request, env);
        tempos.cadastro_checkout = performance.now() - inicio;
        return adicionarServerTimingDiagnostico(resultado, tempos);
      }

      if (url.pathname === "/admin/registrations" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        const body = await request.clone().json();
        if (body.action === "cadastrarInscricao") return await cadastrarInscricaoD1(request, env);
        return await obterInscricoes(request, env);
      }

      if (url.pathname === "/admin/registration-file" && request.method === "GET") {
        return await obterArquivoDocumentoInscricao(request, env);
      }
      if (url.pathname === "/admin/registration-file" && request.method === "POST") {
        return await gerenciarDocumentoInscricao(request, env);
      }
      if (url.pathname === "/admin/registration-confirm" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        const body = await request.json().catch(() => ({}));
        return await confirmarInscricaoPagaD1(env, body);
      }

      if (url.pathname === "/admin/registration-payment" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        const body = await request.json().catch(() => ({}));
        return await alterarPagamentoInscricaoD1(env,body);
      }

      if (url.pathname === "/admin/registration-edit" && request.method === "POST") {
        return await editarInscricaoD1(request, env);
      }

      if (url.pathname === "/admin/registration-detail" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await obterDetalheInscricao(request, env);
      }
      if (url.pathname === "/admin/registration-checkout" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await gerarCheckoutInscricao(request, env);
      }
      if (url.pathname === "/admin/registration-category-change" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await trocarCategoriaInscricaoPaga(request, env);
      }
      if (url.pathname === "/admin/registration-discount" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await concederDescontoInscricao(request, env);
      }
      if (url.pathname === "/webhooks/infinitepay" && request.method === "POST") {
        return await processarWebhookInfinitePayWorker(request, env);
      }
      if (url.pathname === "/public/registration-payment-return" && request.method === "POST") {
        const limiteRetorno = await verificarLimiteApiPublica(request, env, "registration-payment-return", 20, 300000, 300000);
        if (limiteRetorno) return limiteRetorno;
        return await processarRetornoPagamentoPublico(request, env);
      }

      if (url.pathname === "/admin/routes/gpx" && request.method === "POST") {
        return await gerenciarArquivoGpxPercurso(request, env);
      }
      if (url.pathname.startsWith("/public/routes/") && url.pathname.endsWith("/gpx") && request.method === "GET") {
        return await baixarGpxPercurso(request, env);
      }
      if (url.pathname === "/admin/catalog" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await gerenciarCatalogo(request, env);
      }


      if (url.pathname === "/admin/sponsorship-file" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await obterArquivoComprovantePatrocinio(request, env);
      }

      if (url.pathname === "/admin/sponsorships" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        return await gerenciarPatrocinios(request, env);
      }

      if (url.pathname === "/admin/expense-file" && request.method === "POST") {
        return await obterArquivoAnexoDespesa(request, env);
      }

      if (url.pathname === "/admin/expenses" && request.method === "POST") {
        const acessoNegado = await validarAcessoEventoRequisicao(request, env);
        if (acessoNegado) return acessoNegado;
        const body = await request.json();
        if (body.action === "criarDespesa") return await criarDespesaD1(request, env, body);
        if (body.action === "editarDespesa") return await editarDespesaD1(env, body);
        if (body.action === "excluirDespesa") return await excluirDespesaD1(env, body);
        if (body.action === "registrarPagamento") return await registrarPagamentoDespesa(env, body);
        if (body.action === "vincularAnexoPagamento") return await vincularAnexoPagamento(env, body);
        if (body.action === "uploadAnexoDespesa") return await uploadAnexoDespesaViaDrive(env, body);
        if (body.action === "listarAnexosDespesa") return await listarAnexosDespesaViaDrive(env, body);
        return await listarDespesasD1(null, env, body);
      }



      return resposta({

        sucesso: false,

        mensagem: "Rota não encontrada."

      }, 404);



    } catch (erro) {

      console.error(

        "ERRO NA API:",

        erro?.message || String(erro),

        erro?.stack || ""

      );



      return resposta({

        sucesso: false,

        mensagem: "Erro interno na API."

      }, 500);

    }
      })();

    return aplicarCors(response);
  },

  async scheduled(controller, env, ctx) {
    try {
      await env.DB.prepare("DELETE FROM security_block_logs WHERE blocked_at < ?")
        .bind(Date.now() - 180 * 24 * 60 * 60 * 1000).run();
    } catch (error) {
      // A tabela passa a existir quando o primeiro bloqueio é registrado.
      if (!/no such table/i.test(String(error?.message || error))) {
        console.error("NÃO FOI POSSÍVEL LIMPAR O HISTÓRICO DE BLOQUEIOS:", error?.message || String(error));
      }
    }
    try {
      await iniciarBackupD1(env, "automatico", ctx);
    } catch (error) {
      console.error("NÃO FOI POSSÍVEL INICIAR BACKUP AUTOMÁTICO D1:", error?.message || String(error));
    }
  }
};