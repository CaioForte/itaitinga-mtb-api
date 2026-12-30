/*******************************************************
 * ITAITINGA MTB RACE
 * PAINEL ADMINISTRATIVO - V5.7
 *
 * Projeto: mtbitaitingaraceadmin
 *
 * V5.7 - Gerenciamento de usuários
 * - Login administrativo
 * - Sessão via CacheService
 * - Dashboard
 * - Inscrições
 * - Alteração de pagamento
 * - Alteração de status
 * - Configurações
 * - Upload para Google Drive
 * - Nome: CPF - Nome.extensão
 * - Pasta: EVENTO/Inscrições/Inscrição-001, Inscrição-002...
 * - Arquivos privados no Drive
 * - Visualização do arquivo pelo Web App
 *******************************************************/


/* =====================================================
   CONFIGURAÇÕES
   ===================================================== */

const CONFIG = {
 SHEETS: {
  ADMINS: 'Admins',
  INSCRICOES: 'Inscrições',
  CONFIG: 'Configurações',
  LOTES: 'Lotes',
  CATEGORIAS: 'Categorias',
  EVENTOS: 'Eventos'
},

  VALOR_INSCRICAO_PADRAO: 80,

  // 6 horas
  SESSAO_DURACAO: 21600,

  CACHE_PREFIXO: 'MTB_ADMIN_SESSION_'
};


/* =====================================================
   GOOGLE DRIVE
   ===================================================== */

/*
 * A raiz do Drive e o ambiente são configurados nas Propriedades
 * do Script. Não manter IDs de pastas no código-fonte.
 *
 * PRODUCAO:
 *   APP_ENV=PRODUCAO
 *   DRIVE_ROOT_FOLDER_ID=<ID da raiz atual de produção>
 *
 * QA:
 *   APP_ENV=QA
 *   DRIVE_ROOT_FOLDER_ID=<ID exclusivo da pasta ITMR-QA-ANEXOS>
 */
function obterRaizDriveConfigurada_() {
  const propriedades = PropertiesService.getScriptProperties();
  const ambiente = String(propriedades.getProperty("APP_ENV") || "").trim().toUpperCase();
  const raizId = String(propriedades.getProperty("DRIVE_ROOT_FOLDER_ID") || "").trim();

  if (ambiente !== "PRODUCAO" && ambiente !== "QA") {
    throw new Error("Ambiente do Apps Script não configurado. Defina APP_ENV como PRODUCAO ou QA.");
  }
  if (!raizId) {
    throw new Error("Raiz do Google Drive não configurada em DRIVE_ROOT_FOLDER_ID.");
  }

  const raiz = DriveApp.getFolderById(raizId);
  const nomeRaiz = String(raiz.getName() || "").trim();
  if (ambiente === "QA" && nomeRaiz !== "ITMR-QA-ANEXOS") {
    throw new Error("O ambiente QA só pode utilizar a pasta raiz ITMR-QA-ANEXOS.");
  }
  if (ambiente === "PRODUCAO" && nomeRaiz === "ITMR-QA-ANEXOS") {
    throw new Error("O ambiente PRODUCAO não pode utilizar a pasta raiz exclusiva de QA.");
  }
  return raiz;
}

/*
 * Pré-validação manual e somente leitura.
 * Pode ser executada pelo editor do Apps Script antes da publicação.
 * Não cria pastas, arquivos, propriedades ou altera dados do Drive.
 */
function validarConfiguracaoDrive_() {
  const raiz = obterRaizDriveConfigurada_();
  const propriedades = PropertiesService.getScriptProperties();
  return {
    valido: true,
    ambiente: String(propriedades.getProperty("APP_ENV") || "").trim().toUpperCase(),
    raizConfigurada: true,
    nomeRaiz: raiz.getName(),
    mensagem: "Configuração do Google Drive validada. Nenhum arquivo ou pasta foi alterado."
  };
}


/* =====================================================
   CONFIGURAÇÃO INICIAL
   ===================================================== */

function configurarSistema() {

  const ss =
    SpreadsheetApp.getActiveSpreadsheet();

  if (!ss) {
    throw new Error(
      'Não foi possível acessar a planilha vinculada ao projeto.'
    );
  }

  criarAbaAdmins_(ss);
  criarAbaInscricoes_(ss);
  criarAbaConfiguracoes_(ss);
  criarAbaLotes_(ss);
  criarAbaCategorias_(ss);
  criarAbaEventos_(ss);
  criarAbaDespesas_(ss);

  SpreadsheetApp.flush();

  return {
    sucesso: true,
    mensagem: 'Sistema configurado com sucesso.'
  };
}


/* =====================================================
   ABA ADMINS
   ===================================================== */

function criarAbaAdmins_(ss) {

  let sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.ADMINS
    );

  if (!sheet) {
    sheet =
      ss.insertSheet(
        CONFIG.SHEETS.ADMINS
      );
  }

  garantirCabecalho_(
    sheet,
    [
      'ID',
      'Nome',
      'Email',
      'SenhaHash',
      'Ativo',
      'CriadoEm'
    ]
  );
}

/* =====================================================
   ABA EVENTOS
   ===================================================== */

function criarAbaEventos_(ss) {

  let sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.EVENTOS
    );

  if (!sheet) {

    sheet =
      ss.insertSheet(
        CONFIG.SHEETS.EVENTOS
      );
  }

  garantirCabecalho_(
    sheet,
    [
      'ID',
      'Nome',
      'Tipo',
      'Ativo',
      'CriadoEm'
    ]
  );


  /* ---------------------------------------------
     EVENTOS INICIAIS
     --------------------------------------------- */

  const dados =
    sheet
      .getDataRange()
      .getValues();

  const idsExistentes =
    dados
      .slice(1)
      .map(linha =>
        String(linha[0] || '')
          .trim()
          .toUpperCase()
      );


  if (!idsExistentes.includes('MTB2026')) {

    sheet.appendRow([
      'MTB2026',
      'Itaitinga MTB Race',
      'MTB',
      'SIM',
      new Date()
    ]);
  }


  if (!idsExistentes.includes('TRAIL2026')) {

    sheet.appendRow([
      'TRAIL2026',
      'Itaitinga Trail Run',
      'TRAIL',
      'SIM',
      new Date()
    ]);
  }

}
/* =====================================================
   ABA INSCRIÇÕES
   ===================================================== */

function criarAbaInscricoes_(ss) {

  let sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.INSCRICOES
    );

  if (!sheet) {
    sheet =
      ss.insertSheet(
        CONFIG.SHEETS.INSCRICOES
      );
  }

  garantirCabecalho_(
    sheet,
    [
      'NumeroInscricao',
      'Nome',
      'CPF',
      'Email',
      'Telefone',
      'Categoria',
      'Pagamento',
      'StatusInscricao',
      'Valor',
      'DataInscricao',
      'Observacao',
      'OrderNSU',
      'FormaPagamento',
      'TransactionNSU',
      'ComprovantePagamento',
      'DataPagamento',
      'CheckoutURL'
    ]
  );
}


/* =====================================================
   ABA CONFIGURAÇÕES
   ===================================================== */

function criarAbaConfiguracoes_(ss) {

  let sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.CONFIG
    );

  if (!sheet) {
    sheet =
      ss.insertSheet(
        CONFIG.SHEETS.CONFIG
      );
  }

  garantirCabecalho_(
    sheet,
    [
      'Configuracao',
      'Valor'
    ]
  );

  const dados =
    sheet
      .getDataRange()
      .getValues();

  const existentes = {};

  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    if (dados[i][0]) {
      existentes[
        String(dados[i][0])
      ] =
        dados[i][1];
    }
  }

  const configuracoes = [
    [
      'ValorInscricao',
      existentes['ValorInscricao'] !== undefined
        ? existentes['ValorInscricao']
        : CONFIG.VALOR_INSCRICAO_PADRAO
    ],
    [
      'Evento',
      existentes['Evento'] !== undefined
        ? existentes['Evento']
        : 'Itaitinga MTB Race'
    ],
    [
      'Ano',
      existentes['Ano'] !== undefined
        ? existentes['Ano']
        : '2026'
    ]
  ];

  if (sheet.getLastRow() <= 1) {

    sheet
      .getRange(
        2,
        1,
        configuracoes.length,
        2
      )
      .setValues(
        configuracoes
      );

  } else {

    const novas = [];

    configuracoes.forEach(
      function(item) {

        if (
          existentes[item[0]] === undefined
        ) {
          novas.push(item);
        }
      }
    );

    if (novas.length) {

      sheet
        .getRange(
          sheet.getLastRow() + 1,
          1,
          novas.length,
          2
        )
        .setValues(
          novas
        );
    }
  }
}

/* =====================================================
   ABA LOTES
   ===================================================== */

function criarAbaLotes_(ss) {

  let sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.LOTES
    );

  if (!sheet) {

    sheet =
      ss.insertSheet(
        CONFIG.SHEETS.LOTES
      );
  }

  garantirCabecalho_(
    sheet,
    [
      'ID',
      'Nome',
      'DataInicio',
      'DataFim',
      'Valor',
      'Ativo',
      'CriadoEm'
    ]
  );
}

/* =====================================================
   ABA CATEGORIAS
   ===================================================== */

function criarAbaCategorias_(ss) {

  let sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.CATEGORIAS
    );

  if (!sheet) {

    sheet =
      ss.insertSheet(
        CONFIG.SHEETS.CATEGORIAS
      );
  }

  garantirCabecalho_(
    sheet,
    [
      'ID',
      'Nome',
      'IdadeMaxima',
      'Ativo',
      'CriadoEm',
      'Evento',
      'DocumentosObrigatorios'
    ]
  );
}

/* =====================================================
   LISTAR LOTES - MULTI-EVENTOS
   ===================================================== */

function listarLotes_(token, evento) {

  validarSessao_(token);

  evento =
    String(
      evento || ''
    )
      .trim()
      .toUpperCase();


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.LOTES
      );

  if (!sheet) {
    throw new Error(
      'A aba Lotes não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();

  const lotes = [];


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    if (!dados[i][0]) {
      continue;
    }


    /* H = Evento */
    const eventoLinha =
      String(
        dados[i][7] || 'MTB2026'
      )
        .trim()
        .toUpperCase();

    if (
      eventoLinha !== evento
    ) {
      continue;
    }


    lotes.push({

      id:
        String(
          dados[i][0]
        ),

      nome:
        String(
          dados[i][1] || ''
        ),

      dataInicio:
        formatarData_(
          dados[i][2]
        ),

      dataFim:
        formatarData_(
          dados[i][3]
        ),

      valor:
        Number(
          dados[i][4] || 0
        ),

      ativo:
        String(
          dados[i][5] || 'NAO'
        )
          .trim()
          .toUpperCase() === 'SIM',

      criadoEm:
        formatarData_(
          dados[i][6]
        ),

      evento:
        eventoLinha

    });
  }


  return {
    evento:
      evento,

    lotes:
      lotes
  };
}

/* =====================================================
   LOTE VIGENTE - PÚBLICO
   MULTI-EVENTOS
   ===================================================== */

function obterLoteVigentePublico_(evento) {

  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.LOTES
      );

  if (!sheet) {
    throw new Error(
      'A aba Lotes não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  const agora = new Date();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const id =
      dados[i][0];

    if (!id) {
      continue;
    }


    /* =============================================
       EVENTO
       H = Evento
       Índice 7
       ============================================= */

    const eventoLinha =
      String(
        dados[i][7] || 'MTB2026'
      )
        .trim()
        .toUpperCase();

    if (
      eventoLinha !== evento
    ) {
      continue;
    }


    /* =============================================
       STATUS
       ============================================= */

    const ativo =
      String(
        dados[i][5] || ''
      )
        .trim()
        .toUpperCase() === 'SIM';

    if (!ativo) {
      continue;
    }


    /* =============================================
       VIGÊNCIA
       ============================================= */

    const dataInicio =
      dados[i][2];

    const dataFim =
      dados[i][3];

    if (
      !(dataInicio instanceof Date) ||
      !(dataFim instanceof Date)
    ) {
      continue;
    }


    const inicio =
  new Date(dataInicio);

const fim =
  new Date(dataFim);


    if (
  agora >= inicio &&
  agora <= fim
) {

      return {

        id:
          String(id),

        nome:
          String(
            dados[i][1] || ''
          ),

        dataInicio:
          formatarData_(
            dataInicio
          ),

        dataFim:
          formatarData_(
            dataFim
          ),

        valor:
          Number(
            dados[i][4] || 0
          ),

        evento:
          eventoLinha
      };
    }
  }

return {

  id:
    String(id),

  nome:
    String(
      dados[i][1] || ''
    ),

  dataInicio:
    formatarData_(
      dataInicio
    ),

  dataFim:
    formatarData_(
      dataFim
    ),

  valor:
    Number(
      dados[i][4] || 0
    ),

  evento:
    eventoLinha
};
  return null;
}


/* =====================================================
   CRIAR LOTE - MULTI-EVENTOS
   ===================================================== */

function criarLote_(
  token,
  nome,
  dataInicio,
  dataFim,
  valor,
  evento
) {

  const sessao =
    validarSessao_(token);


  nome =
    String(nome || '').trim();


  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  if (!nome) {
    throw new Error(
      'Informe o nome do lote.'
    );
  }


  const valorNumero =
    Number(valor);


  if (
    !isFinite(valorNumero) ||
    valorNumero <= 0
  ) {

    throw new Error(
      'Informe um valor válido para o lote.'
    );
  }


  if (!dataInicio || !dataFim) {

    throw new Error(
      'Informe a vigência do lote.'
    );
  }


  const inicio =
    new Date(dataInicio);

  const fim =
    new Date(dataFim);


  if (
    isNaN(inicio.getTime()) ||
    isNaN(fim.getTime())
  ) {

    throw new Error(
      'Datas de vigência inválidas.'
    );
  }


  if (inicio > fim) {

    throw new Error(
      'A data inicial não pode ser maior que a data final.'
    );
  }


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.LOTES
      );


  if (!sheet) {

    throw new Error(
      'A aba Lotes não existe.'
    );
  }


  const id =
    'LOTE-' +
    Utilities.getUuid()
      .substring(0, 8)
      .toUpperCase();


  const agora =
    new Date();


  /*
   * A = ID
   * B = Nome
   * C = DataInicio
   * D = DataFim
   * E = Valor
   * F = Ativo
   * G = CriadoEm
   * H = Evento
   */

  sheet.appendRow([
    id,
    nome,
    inicio,
    fim,
    valorNumero,
    'SIM',
    agora,
    evento,
    documentos.join('|')
  ]);


  SpreadsheetApp.flush();


  return {

    criado:
      true,

    id:
      id,

    nome:
      nome,

    dataInicio:
      formatarData_(
        inicio
      ),

    dataFim:
      formatarData_(
        fim
      ),

    valor:
      valorNumero,

    ativo:
      true,

    evento:
      evento,

    criadoPor:
      sessao.email
  };
}
/* =====================================================
   ALTERAR STATUS DO LOTE - MULTI-EVENTOS
   ===================================================== */

function alterarStatusLote_(
  token,
  id,
  ativo,
  evento
) {

  const sessao =
    validarSessao_(token);


  id =
    String(
      id || ''
    ).trim();


  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.LOTES
      );


  if (!sheet) {
    throw new Error(
      'A aba Lotes não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const idLinha =
      String(
        dados[i][0] || ''
      ).trim();


    const eventoLinha =
      String(
        dados[i][7] || 'MTB2026'
      )
        .trim()
        .toUpperCase();


    if (
      idLinha === id &&
      eventoLinha === evento
    ) {

      const novoStatus =
        ativo === true ||
        String(
          ativo
        )
          .trim()
          .toUpperCase() === 'SIM';


      sheet
        .getRange(
          i + 1,
          6
        )
        .setValue(
          novoStatus
            ? 'SIM'
            : 'NAO'
        );


      SpreadsheetApp.flush();


      return {

        atualizado:
          true,

        id:
          id,

        ativo:
          novoStatus,

        evento:
          eventoLinha,

        alteradoPor:
          sessao.email
      };
    }
  }


  throw new Error(
    'Lote não encontrado para o evento selecionado.'
  );
}
/* =====================================================
   EXCLUIR LOTE - MULTI-EVENTOS
   ===================================================== */

function excluirLote_(
  token,
  id,
  evento
) {

  const sessao =
    validarSessao_(token);


  id =
    String(
      id || ''
    ).trim();


  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  if (!id) {

    throw new Error(
      'Lote não informado.'
    );
  }


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.LOTES
      );


  if (!sheet) {

    throw new Error(
      'A aba Lotes não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const idLinha =
      String(
        dados[i][0] || ''
      ).trim();


    const eventoLinha =
      String(
        dados[i][7] || 'MTB2026'
      )
        .trim()
        .toUpperCase();


    if (
      idLinha === id &&
      eventoLinha === evento
    ) {

      sheet.deleteRow(
        i + 1
      );

      SpreadsheetApp.flush();


      return {

        excluido:
          true,

        id:
          id,

        evento:
          evento,

        excluidoPor:
          sessao.email
      };
    }
  }


  throw new Error(
    'Lote não encontrado para o evento selecionado.'
  );
}

function normalizarDocumentosCategoria_(documentos) {

  const permitidos = [
    'RG',
    'CPF',
    'CERTIDAO',
    'COMPROVANTE_RESIDENCIA'
  ];

  let lista = [];

  if (Array.isArray(documentos)) {
    lista = documentos;
  } else if (documentos !== null && documentos !== undefined && documentos !== '') {
    lista = String(documentos).split('|');
  }

  const unicos = [];

  lista.forEach(function(item) {
    const codigo = String(item || '').trim().toUpperCase();
    if (permitidos.indexOf(codigo) !== -1 && unicos.indexOf(codigo) === -1) {
      unicos.push(codigo);
    }
  });

  return unicos;
}


/* =====================================================
   LISTAR CATEGORIAS - MULTI-EVENTOS
   ===================================================== */

function listarCategorias_(token, evento) {

  validarSessao_(token);


  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.CATEGORIAS
      );


  if (!sheet) {
    throw new Error(
      'A aba Categorias não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  const categorias = [];


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    if (!dados[i][0]) {
      continue;
    }


    /* F = Evento */
    const eventoLinha =
      String(
        dados[i][5] || 'MTB2026'
      )
        .trim()
        .toUpperCase();


    if (
      eventoLinha !== evento
    ) {
      continue;
    }


    categorias.push({

      id:
        String(
          dados[i][0]
        ),

      nome:
        String(
          dados[i][1] || ''
        ),

      idadeMaxima:
        dados[i][2] === '' ||
        dados[i][2] === null
          ? null
          : Number(
              dados[i][2]
            ),

      ativo:
        String(
          dados[i][3] || 'NAO'
        )
          .trim()
          .toUpperCase() === 'SIM',

      criadoEm:
        formatarData_(
          dados[i][4]
        ),

      evento:
        eventoLinha,

      documentosObrigatorios:
        normalizarDocumentosCategoria_(
          dados[i][6] || ''
        )
    });
  }


  return {

    evento:
      evento,

    categorias:
      categorias
  };
}

/* =====================================================
   CRIAR CATEGORIA - MULTI-EVENTOS
   ===================================================== */

function criarCategoria_(
  token,
  nome,
  idadeMaxima,
  evento,
  documentosObrigatorios
) {

  const sessao =
    validarSessao_(token);

  nome =
    String(nome || '').trim();

  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();

  const documentos =
    normalizarDocumentosCategoria_(
      documentosObrigatorios
    );


  if (!nome) {
    throw new Error(
      'Informe o nome da categoria.'
    );
  }


  let idade = null;

  if (
    idadeMaxima !== '' &&
    idadeMaxima !== null &&
    idadeMaxima !== undefined
  ) {

    idade =
      Number(idadeMaxima);

    if (
      !isFinite(idade) ||
      idade <= 0 ||
      idade > 120
    ) {

      throw new Error(
        'Informe uma idade máxima válida.'
      );
    }
  }


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.CATEGORIAS
      );


  if (!sheet) {

    throw new Error(
      'A aba Categorias não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const nomeLinha =
      String(
        dados[i][1] || ''
      )
        .trim()
        .toLowerCase();


    const eventoLinha =
      String(
        dados[i][5] || 'MTB2026'
      )
        .trim()
        .toUpperCase();


    if (
      nomeLinha ===
        nome.toLowerCase() &&
      eventoLinha === evento
    ) {

      throw new Error(
        'Já existe uma categoria com este nome neste evento.'
      );
    }
  }


  const id =
    'CAT-' +
    Utilities.getUuid()
      .substring(0, 8)
      .toUpperCase();


  const agora =
    new Date();


  /*
   * A = ID
   * B = Nome
   * C = IdadeMaxima
   * D = Ativo
   * E = CriadoEm
   * F = Evento
   */

  sheet.appendRow([
    id,
    nome,
    idade,
    'SIM',
    agora,
    evento
  ]);


  SpreadsheetApp.flush();


  return {

    criado:
      true,

    id:
      id,

    nome:
      nome,

    idadeMaxima:
      idade,

    ativo:
      true,

    evento:
      evento,

    documentosObrigatorios:
      documentos,

    criadoPor:
      sessao.email
  };
}


/* =====================================================
   EDITAR CATEGORIA - MULTI-EVENTOS
   ===================================================== */

function editarCategoria_(
  token,
  id,
  nome,
  idadeMaxima,
  evento,
  documentosObrigatorios
) {

  const sessao =
    validarSessao_(token);


  id =
    String(id || '').trim();

  nome =
    String(nome || '').trim();

  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();

  const documentos =
    normalizarDocumentosCategoria_(
      documentosObrigatorios
    );


  if (!id) {
    throw new Error(
      'Categoria não informada.'
    );
  }

  if (!nome) {
    throw new Error(
      'Informe o nome da categoria.'
    );
  }


  /* =================================================
     VALIDAR IDADE MÁXIMA
     ================================================= */

  let idade = null;

  if (
    idadeMaxima !== '' &&
    idadeMaxima !== null &&
    idadeMaxima !== undefined
  ) {

    idade =
      Number(idadeMaxima);

    if (
      !isFinite(idade) ||
      idade <= 0 ||
      idade > 120
    ) {

      throw new Error(
        'Informe uma idade máxima válida.'
      );
    }
  }


  /* =================================================
     LOCALIZAR ABA
     ================================================= */

  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.CATEGORIAS
      );


  if (!sheet) {

    throw new Error(
      'A aba Categorias não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  /* =================================================
     LOCALIZAR CATEGORIA
     ================================================= */

  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const idLinha =
      String(
        dados[i][0] || ''
      ).trim();


    /* F = Evento */
    const eventoLinha =
      String(
        dados[i][5] || 'MTB2026'
      )
        .trim()
        .toUpperCase();


    if (
      idLinha === id &&
      eventoLinha === evento
    ) {

      /* =============================================
         VERIFICAR NOME DUPLICADO NO MESMO EVENTO
         ============================================= */

      for (
        let j = 1;
        j < dados.length;
        j++
      ) {

        if (j === i) {
          continue;
        }


        const nomeComparacao =
          String(
            dados[j][1] || ''
          )
            .trim()
            .toLowerCase();


        const eventoComparacao =
          String(
            dados[j][5] || 'MTB2026'
          )
            .trim()
            .toUpperCase();


        if (
          nomeComparacao ===
            nome.toLowerCase() &&
          eventoComparacao === evento
        ) {

          throw new Error(
            'Já existe uma categoria com este nome neste evento.'
          );
        }
      }


      /*
       * A = ID
       * B = Nome
       * C = Idade máxima
       * D = Ativo
       * E = Criado em
       * F = Evento
       */


      sheet
        .getRange(
          i + 1,
          2
        )
        .setValue(
          nome
        );


      sheet
        .getRange(
          i + 1,
          3
        )
        .setValue(
          idade
        );

      sheet
        .getRange(
          i + 1,
          7
        )
        .setValue(
          documentos.join('|')
        );


      SpreadsheetApp.flush();


      return {

        atualizado:
          true,

        id:
          id,

        nome:
          nome,

        idadeMaxima:
          idade,

        ativo:
          String(
            dados[i][3] || 'NAO'
          )
            .trim()
            .toUpperCase() === 'SIM',

        evento:
          eventoLinha,

        documentosObrigatorios:
          documentos,

        alteradoPor:
          sessao.email
      };
    }
  }


  throw new Error(
    'Categoria não encontrada para o evento selecionado.'
  );
}


/* =====================================================
   EXCLUIR CATEGORIA - MULTI-EVENTOS
   ===================================================== */

function excluirCategoria_(
  token,
  id,
  evento
) {

  const sessao =
    validarSessao_(token);


  id =
    String(
      id || ''
    ).trim();


  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  if (!id) {

    throw new Error(
      'Categoria não informada.'
    );
  }


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.CATEGORIAS
      );


  if (!sheet) {

    throw new Error(
      'A aba Categorias não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const idLinha =
      String(
        dados[i][0] || ''
      ).trim();


    /* F = Evento */
    const eventoLinha =
      String(
        dados[i][5] || 'MTB2026'
      )
        .trim()
        .toUpperCase();


    if (
      idLinha === id &&
      eventoLinha === evento
    ) {

      const nome =
        String(
          dados[i][1] || ''
        ).trim();


      sheet.deleteRow(
        i + 1
      );


      SpreadsheetApp.flush();


      return {

        excluido:
          true,

        id:
          id,

        nome:
          nome,

        evento:
          eventoLinha,

        excluidoPor:
          sessao.email
      };
    }
  }


  throw new Error(
    'Categoria não encontrada para o evento selecionado.'
  );
}

/* =====================================================
   EDITAR LOTE - MULTI-EVENTOS
   ===================================================== */

function editarLote_(
  token,
  id,
  nome,
  dataInicio,
  dataFim,
  valor,
  evento
) {

  const sessao =
    validarSessao_(token);


  id =
    String(id || '').trim();

  nome =
    String(nome || '').trim();

  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  if (!id) {
    throw new Error(
      'Lote não informado.'
    );
  }

  if (!nome) {
    throw new Error(
      'Informe o nome do lote.'
    );
  }


  const valorNumero =
    Number(valor);

  if (
    !isFinite(valorNumero) ||
    valorNumero <= 0
  ) {

    throw new Error(
      'Informe um valor válido para o lote.'
    );
  }


  if (!dataInicio || !dataFim) {

    throw new Error(
      'Informe a vigência do lote.'
    );
  }


  const inicio =
    new Date(dataInicio);

  const fim =
    new Date(dataFim);


  if (
    isNaN(inicio.getTime()) ||
    isNaN(fim.getTime())
  ) {

    throw new Error(
      'Datas de vigência inválidas.'
    );
  }


  if (inicio > fim) {

    throw new Error(
      'A data inicial não pode ser maior que a data final.'
    );
  }


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.LOTES
      );


  if (!sheet) {

    throw new Error(
      'A aba Lotes não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const idLinha =
      String(
        dados[i][0] || ''
      ).trim();


    /* H = Evento */
    const eventoLinha =
      String(
        dados[i][7] || 'MTB2026'
      )
        .trim()
        .toUpperCase();


    if (
      idLinha === id &&
      eventoLinha === evento
    ) {

      /*
       * A = ID
       * B = Nome
       * C = Data início
       * D = Data fim
       * E = Valor
       * F = Ativo
       * G = Criado em
       * H = Evento
       */

      sheet
        .getRange(
          i + 1,
          2
        )
        .setValue(
          nome
        );


      sheet
        .getRange(
          i + 1,
          3
        )
        .setValue(
          inicio
        );


      sheet
        .getRange(
          i + 1,
          4
        )
        .setValue(
          fim
        );


      sheet
        .getRange(
          i + 1,
          5
        )
        .setValue(
          valorNumero
        );


      SpreadsheetApp.flush();


      return {

        atualizado:
          true,

        id:
          id,

        nome:
          nome,

        dataInicio:
          formatarData_(
            inicio
          ),

        dataFim:
          formatarData_(
            fim
          ),

        valor:
          valorNumero,

        ativo:
          String(
            dados[i][5] || 'NAO'
          )
            .trim()
            .toUpperCase() === 'SIM',

        evento:
          eventoLinha,

        alteradoPor:
          sessao.email
      };
    }
  }


  throw new Error(
    'Lote não encontrado para o evento selecionado.'
  );
}

/* =====================================================
   ALTERAR STATUS DA CATEGORIA - MULTI-EVENTOS
   ===================================================== */

function alterarStatusCategoria_(
  token,
  id,
  ativo,
  evento
) {

  const sessao =
    validarSessao_(token);


  id =
    String(
      id || ''
    ).trim();


  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.CATEGORIAS
      );


  if (!sheet) {
    throw new Error(
      'A aba Categorias não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const idLinha =
      String(
        dados[i][0] || ''
      ).trim();


    /* F = Evento */
    const eventoLinha =
      String(
        dados[i][5] || 'MTB2026'
      )
        .trim()
        .toUpperCase();


    if (
      idLinha === id &&
      eventoLinha === evento
    ) {

      const novoStatus =
        ativo === true ||
        String(
          ativo
        )
          .trim()
          .toUpperCase() === 'SIM';


      sheet
        .getRange(
          i + 1,
          4
        )
        .setValue(
          novoStatus
            ? 'SIM'
            : 'NAO'
        );


      SpreadsheetApp.flush();


      return {

        atualizado:
          true,

        id:
          id,

        ativo:
          novoStatus,

        evento:
          eventoLinha,

        alteradoPor:
          sessao.email
      };
    }
  }


  throw new Error(
    'Categoria não encontrada para o evento selecionado.'
  );
}

function salvarConfiguracaoSite_(token, dados) {

  validarSessao_(token);

  const ss =
    SpreadsheetApp.getActiveSpreadsheet();

  const sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.CONFIG
    );

  if (!sheet) {
    throw new Error(
      'A aba Configurações não existe.'
    );
  }

  const configuracoes = {

    SiteNomeEvento:
      String(
        dados.nomeEvento || ''
      ).trim(),

    SiteModalidade:
      String(
        dados.modalidade || ''
      ).trim(),

    SiteDataEvento:
      String(
        dados.dataEvento || ''
      ).trim(),

    SiteHorario:
      String(
        dados.horario || ''
      ).trim(),

    SiteCidade:
      String(
        dados.cidade || ''
      ).trim(),

    SiteEstado:
      String(
        dados.estado || ''
      )
        .trim()
        .toUpperCase(),

    SiteDistancia:
      String(
        dados.distancia || ''
      ).trim(),

    SiteAltimetria:
      String(
        dados.altimetria || ''
      ).trim()

  };


  const valores =
    sheet
      .getDataRange()
      .getValues();


  Object
    .keys(configuracoes)
    .forEach(chave => {

      let linhaEncontrada = -1;

      for (
        let i = 0;
        i < valores.length;
        i++
      ) {

        const chaveLinha =
          String(
            valores[i][0] || ''
          ).trim();

        if (chaveLinha === chave) {

          linhaEncontrada =
            i + 1;

          break;
        }

      }


      const valor =
        configuracoes[chave];


      if (linhaEncontrada > 0) {

        sheet
          .getRange(
            linhaEncontrada,
            2
          )
          .setValue(valor);

      } else {

        sheet.appendRow([
          chave,
          valor
        ]);

      }

    });


  return {
    sucesso: true,
    mensagem:
      'Informações do site salvas com sucesso.'
  };

}

function obterConfiguracaoSite_(token) {

  validarSessao_(token);

  const ss =
    SpreadsheetApp.getActiveSpreadsheet();

  const sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.CONFIG
    );

  if (!sheet) {
    throw new Error(
      'A aba Configurações não existe.'
    );
  }

  const valores =
    sheet
      .getDataRange()
      .getValues();

  const mapa = {};

  valores.forEach(linha => {

    const chave =
      String(
        linha[0] || ''
      ).trim();

    if (!chave) return;

    mapa[chave] =
      linha[1];

  });


  /* =========================================
     FORMATAR DATA
     ========================================= */

  function formatarData(valor) {

    if (!valor) {
      return '';
    }

    if (
      Object.prototype.toString.call(valor) ===
      '[object Date]'
    ) {

      return Utilities.formatDate(
        valor,
        Session.getScriptTimeZone(),
        'yyyy-MM-dd'
      );

    }

    return String(valor).trim();

  }


  /* =========================================
     FORMATAR HORA
     ========================================= */

  function formatarHora(valor) {

    if (!valor) {
      return '';
    }

    if (
      Object.prototype.toString.call(valor) ===
      '[object Date]'
    ) {

      return Utilities.formatDate(
        valor,
        Session.getScriptTimeZone(),
        'HH:mm'
      );

    }

    return String(valor)
      .trim()
      .substring(0, 5);

  }


  return {

    nomeEvento:
      String(
        mapa.SiteNomeEvento || ''
      ),

    modalidade:
      String(
        mapa.SiteModalidade || ''
      ),

    dataEvento:
      formatarData(
        mapa.SiteDataEvento
      ),

    horario:
      formatarHora(
        mapa.SiteHorario
      ),

    cidade:
      String(
        mapa.SiteCidade || ''
      ),

    estado:
      String(
        mapa.SiteEstado || ''
      ),

    distancia:
      String(
        mapa.SiteDistancia || ''
      ),

    altimetria:
      String(
        mapa.SiteAltimetria || ''
      )

  };

}
/* =====================================================
   ADMIN DE TESTE
   ===================================================== */

function criarAdminTeste_(ss) {

  const sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.ADMINS
    );

  const dados =
    sheet
      .getDataRange()
      .getValues();

  const emailTeste =
    'admin@mtbitaitingarace.com';

  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const email =
      String(
        dados[i][2] || ''
      )
        .trim()
        .toLowerCase();

    if (email === emailTeste) {
      return;
    }
  }

  sheet.appendRow([
    gerarId_(),
    'Administrador',
    emailTeste,
    hashSenha_('123456'),
    'SIM',
    new Date()
  ]);
}


/* =====================================================
   INSCRIÇÃO DE TESTE
   ===================================================== */

function criarInscricaoTeste_(ss) {

  const sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.INSCRICOES
    );

  const dados =
    sheet
      .getDataRange()
      .getValues();

  if (dados.length > 1) {
    return;
  }

  sheet.appendRow([
    1,
    'Atleta Teste',
    '11111111111',
    'atleta@teste.com',
    '85999999999',
    'Elite Masculino',
    'Pago',
    'Confirmado',
    CONFIG.VALOR_INSCRICAO_PADRAO,
    new Date(),
    ''
  ]);
}


/* =====================================================
   WEB APP - GET
   ===================================================== */

function doGet(e) {

  try {

    const params =
      e && e.parameter
        ? e.parameter
        : {};

    const action =
      String(
        params.action || 'status'
      );


    /*
     * Visualização privada do arquivo.
     */

    if (action === 'arquivo') {
      // Downloads de anexos devem passar pelo Worker, que valida a sessão
      // e o acesso do administrador ao evento. O endpoint legado aceitava
      // token na URL e não aplicava a autorização por evento do D1.
      return paginaArquivoErro_(
        'A visualização direta foi desativada. Acesse o anexo pelo painel administrativo.'
      );
    }


    switch (action) {

      case 'publicStatusPagamento':
  return resposta_(
    true,
    consultarStatusPagamentoPublico_(
      params.inscricao
    )
  );

      case 'status':

        return resposta_(
          true,
          {
            sistema:
              'Itaitinga MTB Race Admin',

            versao:
              '5.0',

            status:
              'online'
          }
        );


    case 'dashboard':

  return resposta_(
    true,
    obterDashboard_(
      params.token,
      params.evento
    )
  );

        
case "despesas":

  return resposta_(
    true,
    listarDespesas_(
      params.token,
      params.evento
    )
  );

   case 'inscricoes':

  return resposta_(
    true,
    listarInscricoes_(
      params.token,
      params.evento
    )
  );


      case 'inscricao':

  return resposta_(
    true,
    consultarInscricao_(
      params.token,
      params.id,
      params.evento
    )
  );


      case 'usuarios':

        return resposta_(
          true,
          listarUsuarios_(
            params.token
          )
        );


      case 'configuracoes':

        return resposta_(
          true,
          obterConfiguracoes_(
            params.token
          )
        );


      case 'consultar':
      case 'publicConsultar':

  return resposta_(
    true,
    consultarInscricaoPublica_(
      params.cpf,
      params.evento
    )
  );

        case 'publicConsultarOrder':

  return resposta_(
    true,
    consultarInscricaoPublicaPorOrder_(
      params.order_nsu
    )
  );


      case 'categorias':
      case 'publicCategorias':

  return resposta_(
    true,
    obterCategoriasPublicas_(
      params.evento
    )
  );

      default:

        return resposta_(
          false,
          null,
          'Ação não encontrada.'
        );

       case 'lotes':
  return resposta_(
    true,
    listarLotes_(
      params.token,
      params.evento
    )
  );


case 'publicLoteVigente':

  return resposta_(
    true,
    obterLoteVigentePublico_(
      params.evento
    )
  );

case 'adminCategorias':

  return resposta_(
    true,
    listarCategorias_(
      params.token,
  params.evento
    )
  );

  case 'siteConfigArquivo':
  return resposta_(
    true,
    obterConfiguracaoSiteArquivo_(
      params.token,
      params.evento
    )
  );

case 'siteConfig':
  return resposta_(
    true,
    obterConfiguracaoSite_(
      params.token
    )
  );
case "anexosDespesa":

  return resposta_(
    true,
    listarAnexosDespesa_(
      params.token,
      params.numero,
      params.evento
    )
  );
  case 'criarLote':

  return resposta_(
    true,
    criarLote_(
      body.token,
      body.nome,
      body.dataInicio,
      body.dataFim,
      body.valor
    )
  );


case 'alterarStatusLote':

  return resposta_(
    true,
    alterarStatusLote_(
      body.token,
      body.id,
      body.ativo
    )
  );


case 'criarCategoria':

  return resposta_(
    true,
    criarCategoria_(
      body.token,
  body.nome,
  body.idadeMaxima,
  body.evento,
  body.documentosObrigatorios
    )
  );


case 'alterarStatusCategoria':

  return resposta_(
    true,
    alterarStatusCategoria_(
      body.token,
      body.id,
      body.ativo
    )
  );
    }

  } catch (erro) {

    return resposta_(
      false,
      null,
      erro.message
    );
    
  }
  

}


function consultarStatusPagamentoPublico_(numeroInscricao) {

  const numero =
    String(
      numeroInscricao || ''
    ).trim();

  if (!numero) {

    throw new Error(
      'Número da inscrição não informado.'
    );

  }


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.INSCRICOES
      );


  if (!sheet) {

    throw new Error(
      'A aba Inscrições não existe.'
    );

  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const numeroLinha =
      String(
        dados[i][0] || ''
      ).trim();


    if (
      numeroLinha === numero
    ) {

      return {

        encontrado: true,

        numeroInscricao:
          dados[i][0],

        categoria:
          dados[i][5] || '',

        pagamento:
          dados[i][6] || '',

        statusInscricao:
          dados[i][7] || ''

      };

    }

  }


  return {

    encontrado: false

  };

}


/* =====================================================
   WEB APP - POST
   ===================================================== */

function doPost(e) {

  try {

    const body =
      obterBody_(e);


    /* =================================================
       WEBHOOK INFINITEPAY
       ================================================= */

    if (
      body.invoice_slug &&
      body.transaction_nsu &&
      body.order_nsu
    ) {

      return resposta_(
        true,
        processarWebhookInfinitePay_(
          body
        )
      );

    }


    const action =
      String(
        body.action || ''
      );


    switch (action) {

      case 'login':

        return resposta_(
          true,
          fazerLogin_(
            body.email,
            body.senha
          )
        );

        case "criarDespesa":

  return resposta_(
    true,
    criarDespesa_(
      body.token,
      body
    )
  );
case "editarDespesa":

  return resposta_(
    true,
    editarDespesa_(
      body.token,
      body
    )
  );

  case "excluirDespesa":

  return resposta_(
    true,
    excluirDespesa_(
      body.token,
      body
    )
  );

      case 'logout':

        return resposta_(
          true,
          fazerLogout_(
            body.token
          )
        );


      case 'usuarios':

        return resposta_(
          true,
          listarUsuarios_(
            body.token
          )
        );


      case 'criarUsuario':

        return resposta_(
          true,
          criarUsuario_(
            body.token,
            body.nome,
            body.email,
            body.senha
          )
        );


      case 'alterarSenhaUsuario':

        return resposta_(
          true,
          alterarSenhaUsuario_(
            body.token,
            body.id,
            body.senha
          )
        );


      case 'dashboard':

        return resposta_(
          true,
        obterDashboard_(
  body.token,
  body.evento
)
        );


      case 'inscricoes':

  return resposta_(
    true,
    listarInscricoes_(
      body.token,
      body.evento
    )
  );


      case 'inscricao':

        return resposta_(
          true,
          consultarInscricao_(
            body.token,
            body.id
          )
        );

        case 'salvarSiteConfigArquivo':

  return resposta_(
    true,
    salvarConfiguracaoSiteArquivo_(
      body.token,
      body
    )
  );

case 'salvarSiteConfig':

  return resposta_(
    true,
    salvarConfiguracaoSite_(
      body.token,
      body
    )
  );
case "emailPagamentoConfirmadoWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  enviarEmailPagamentoConfirmado_(body.dados || {});
  return resposta_(true, { enviado: true });
}

case "emailRevisaoDocumentoWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  const dados = body.dados || {};
  const email = String(dados.email || "").trim();
  if (!email) return resposta_(true, { enviado: false, motivo: "E-mail não cadastrado." });
  const aprovado = dados.aprovado === true;
  const assunto = aprovado ? "Documento aprovado - Itaitinga MTB Race" : "Documento precisa ser corrigido - Itaitinga MTB Race";
  const mensagem = aprovado
    ? "Olá, " + String(dados.nome || "atleta") + "! Seu documento " + String(dados.tipoDocumento || "") + " foi aprovado pela organização da " + String(dados.evento || "Itaitinga MTB Race") + "."
    : "Olá, " + String(dados.nome || "atleta") + "! O documento " + String(dados.tipoDocumento || "") + " da inscrição " + String(dados.numeroInscricao || "") + " foi recusado. Motivo: " + String(dados.motivo || "") + ". Envie o documento correto até " + String(dados.prazo || "") + " pelo site de inscrições, consultando seu CPF e código de acesso. Se precisar de ajuda, entre em contato com a organização.";
  MailApp.sendEmail({to: email, subject: assunto, body: mensagem, name: "Itaitinga MTB Race"});
  return resposta_(true, { enviado: true });
}

case "uploadAnexoInscricaoWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, uploadAnexoInscricaoViaWorker_(body));
}

case "listRegistrationFilesWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, listarAnexosInscricaoWorker_(body));
}

case "getRegistrationFileWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, obterAnexoInscricaoWorker_(body));
}

case "uploadAnexoPatrocinioWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, uploadAnexoPatrocinio_(body));
}

case "getSponsorshipAttachmentWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, obterAnexoPatrocinioWorker_(body));
}

case "uploadChecklistAttachmentWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, uploadAnexoChecklist_(body));
}

case "getChecklistAttachmentWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, obterAnexoChecklistWorker_(body));
}

case "saveD1BackupWorker":
  return resposta_(true, salvarBackupD1Worker_(body));

case "uploadKitPickupPhotoWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, uploadFotoRetiradaKitWorker_(body));
}

case "getKitPickupPhotoWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, obterFotoRetiradaKitWorker_(body));
}

case "uploadAnexoDespesaWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, uploadAnexoDespesa_(body, true));
}

case "listExpenseAttachmentsWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, listarAnexosDespesaWorker_(body));
}

case "checkExpenseAttachmentsWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, verificarAnexosDespesaWorker_(body));
}

case "getExpensePaymentAttachmentWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, obterAnexoDespesaWorker_(body));
}

case "checkExpenseAttachmentWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, verificarAnexoDespesaWorker_(body));
}

case "getLegacySponsorshipAttachmentWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, obterAnexoPatrocinioLegadoWorker_(body));
}

case "uploadRouteGpxWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, uploadRouteGpxWorker_(body));
}

case "reconcileAttachmentInventoryWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, reconciliarInventarioAnexosWorker_(body));
}

case "getRouteGpxWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, obterRouteGpxWorker_(body));
}

case "deleteRouteGpxWorker": {
  const esperado = PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if (!esperado || String(body.internalSecret || "") !== esperado) throw new Error("Solicitação interna não autorizada.");
  return resposta_(true, excluirRouteGpxWorker_(body));
}

case "uploadAnexoDespesa":
  return resposta_(true, uploadAnexoDespesa_(body));

      case 'cadastrarInscricao':

        return resposta_(
          true,
          cadastrarInscricao_(body)
        );


      case 'alterarStatus':

        return resposta_(
          true,
          alterarStatusInscricao_(
            body.token,
            body.id,
            body.status
          )
        );


      case 'alterarPagamento':

        return resposta_(
          true,
          alterarPagamento_(
            body.token,
            body.id,
            body.pagamento
          )
        );


      case 'editarInscricao':

        return resposta_(
          true,
          editarInscricao_(body)
        );


      case 'validarInscricao':

        return resposta_(
          true,
          validarInscricao_(
            body.token,
            body.id
          )
        );


      /* =================================================
         CONFIGURAÇÕES
         ================================================= */

      case 'configuracoes':

        return resposta_(
          true,
          obterConfiguracoes_(
            body.token
          )
        );


      case 'alterarConfiguracao':

        return resposta_(
          true,
          alterarConfiguracao_(
            body.token,
            body.chave,
            body.valor
          )
        );


      case 'uploadArquivo':

        return resposta_(
          true,
          uploadArquivo_(body)
        );
case 'siteConfig':
  return resposta_(
    true,
    obterConfiguracaoSite_(
      params.token
    )
  );

  case 'publicSiteConfig':
  return resposta_(
    true,
    obterConfiguracaoSitePublica_()
  );

     /* =================================================
   LOTES
   ================================================= */

case 'listarLotes':

  return resposta_(
    true,
    listarLotes_(
       body.token,
  body.evento
    )
  );


case 'criarLote':

  return resposta_(
    true,
    criarLote_(
      body.token,
      body.nome,
      body.dataInicio,
      body.dataFim,
      body.valor,
      body.evento
    )
  );


case 'excluirLote':

  return resposta_(
    true,
    excluirLote_(
      body.token,
      body.id,
      body.evento
    )
  );


case 'editarLote':

  return resposta_(
    true,
    editarLote_(
      body.token,
      body.id,
      body.nome,
      body.dataInicio,
      body.dataFim,
      body.valor,
      body.evento
    )
  );


case 'alterarStatusLote':

  return resposta_(
    true,
    alterarStatusLote_(
      body.token,
      body.id,
      body.ativo,
      body.evento
    )
  );
           /* =================================================
         CATEGORIAS
         ================================================= */

      case 'listarCategorias':

        return resposta_(
          true,
          listarCategorias_(
            body.token,
  body.evento
          )
        );


      case 'criarCategoria':

        return resposta_(
          true,
          criarCategoria_(
            body.token,
  body.nome,
  body.idadeMaxima,
  body.evento,
  body.documentosObrigatorios
          )
        );


      case 'editarCategoria':

        return resposta_(
          true,
          editarCategoria_(
            body.token,
  body.id,
  body.nome,
  body.idadeMaxima,
  body.evento,
  body.documentosObrigatorios
          )
        );

        case 'excluirCategoria':

  return resposta_(
    true,
    excluirCategoria_(
      body.token,
  body.id,
  body.evento
    )
  );

      case 'alterarStatusCategoria':

        return resposta_(
          true,
          alterarStatusCategoria_(
            body.token,
  body.id,
  body.ativo,
  body.evento
          )
        );

      /* =================================================
         CADASTRO PÚBLICO
         ================================================= */

      case 'publicCadastrar':
      case 'cadastrarPublico':

        return resposta_(
          true,
          cadastrarInscricaoPublica_(
            body
          )
        );
        


      /* =================================================
         AÇÃO NÃO ENCONTRADA
         ================================================= */

      default:

        return resposta_(
          false,
          null,
          'Ação POST não encontrada.'
        );
    }

  } catch (erro) {

    return resposta_(
      false,
      null,
      erro.message
    );
  }
}



function salvarBackupD1Worker_(body) {
  const secret=PropertiesService.getScriptProperties().getProperty("CLOUDFLARE_UPLOAD_SECRET");
  if(!secret||String(body.internalSecret||"")!==secret) throw new Error("Solicitação interna não autorizada.");
  const name=String(body.fileName||"").trim(), sql=String(body.sql||"");
  const size=Utilities.newBlob(sql,"application/sql","backup.sql").getBytes().length;
  if(!/^itaitinga-mtb-d1-\d{8}T\d{6}Z\.sql$/.test(name)) throw new Error("Nome de backup inválido.");
  if(size<100||size>30*1024*1024||!/CREATE TABLE/i.test(sql)) throw new Error("Conteúdo SQL inválido ou acima do limite permitido.");
  const props=PropertiesService.getScriptProperties();
  let folderId=props.getProperty("D1_BACKUP_FOLDER_ID"), folder;
  if(folderId) folder=DriveApp.getFolderById(folderId);
  else { folder=DriveApp.createFolder("Itaitinga MTB Race - Backups D1"); props.setProperty("D1_BACKUP_FOLDER_ID",folder.getId()); }
  const file=folder.createFile(Utilities.newBlob(sql,"application/sql",name));
  if(file.getSize()!==size){file.setTrashed(true);throw new Error("Tamanho do arquivo no Drive não confere.");}
  const removed=aplicarRetencaoBackupsD1_(folder);
  return {fileId:file.getId(),name:file.getName(),sizeBytes:file.getSize(),url:file.getUrl(),removed};
}
function aplicarRetencaoBackupsD1_(folder) {
  const now=Date.now(), items=[], it=folder.getFiles();
  while(it.hasNext()){const f=it.next();if(/^itaitinga-mtb-d1-\d{8}T\d{6}Z\.sql$/.test(f.getName()))items.push({file:f,time:f.getDateCreated().getTime()});}
  items.sort((a,b)=>b.time-a.time);
  const d30=30*86400000,d84=84*86400000,weeks=new Set();let removed=0;
  items.forEach(item=>{
    const age=now-item.time;let keep=age<=d30;
    if(!keep&&age<=d84){const week=Utilities.formatDate(new Date(item.time),"UTC","YYYY-'W'ww");if(!weeks.has(week)){weeks.add(week);keep=true;}}
    if(!keep){item.file.setTrashed(true);removed++;}
  });
  return removed;
}

function obterConfiguracaoSitePublica_() {

  const ss =
    SpreadsheetApp.getActiveSpreadsheet();

  const sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.CONFIG
    );

  if (!sheet) {
    throw new Error(
      'A aba Configurações não existe.'
    );
  }

  const valores =
    sheet
      .getDataRange()
      .getValues();

  const mapa = {};

  valores.forEach(linha => {

    const chave =
      String(
        linha[0] || ''
      ).trim();

    if (!chave) return;

    mapa[chave] =
      linha[1];

  });


  function formatarData(valor) {

    if (!valor) {
      return '';
    }

    if (
      Object.prototype.toString.call(valor) ===
      '[object Date]'
    ) {

      return Utilities.formatDate(
        valor,
        Session.getScriptTimeZone(),
        'yyyy-MM-dd'
      );

    }

    return String(valor).trim();
  }


  function formatarHora(valor) {

    if (!valor) {
      return '';
    }

    if (
      Object.prototype.toString.call(valor) ===
      '[object Date]'
    ) {

      return Utilities.formatDate(
        valor,
        Session.getScriptTimeZone(),
        'HH:mm'
      );

    }

    return String(valor)
      .trim()
      .substring(0, 5);
  }


  return {

    nomeEvento:
      String(
        mapa.SiteNomeEvento || ''
      ),

    modalidade:
      String(
        mapa.SiteModalidade || ''
      ),

    dataEvento:
      formatarData(
        mapa.SiteDataEvento
      ),

    horario:
      formatarHora(
        mapa.SiteHorario
      ),

    cidade:
      String(
        mapa.SiteCidade || ''
      ),

    estado:
      String(
        mapa.SiteEstado || ''
      ),

    distancia:
      String(
        mapa.SiteDistancia || ''
      ),

    altimetria:
      String(
        mapa.SiteAltimetria || ''
      )

  };

}
/* =====================================================
   EDITAR LOTE
   ===================================================== */

function editarLote_(
  token,
  id,
  nome,
  dataInicio,
  dataFim,
  valor
) {

  const sessao =
    validarSessao_(token);

  id =
    String(id || '').trim();

  nome =
    String(nome || '').trim();

  if (!id) {
    throw new Error(
      'Lote não informado.'
    );
  }

  if (!nome) {
    throw new Error(
      'Informe o nome do lote.'
    );
  }

  const valorNumero =
    Number(valor);

  if (
    !isFinite(valorNumero) ||
    valorNumero <= 0
  ) {

    throw new Error(
      'Informe um valor válido para o lote.'
    );
  }

  if (!dataInicio || !dataFim) {

    throw new Error(
      'Informe a vigência do lote.'
    );
  }

  const inicio =
    new Date(dataInicio);

  const fim =
    new Date(dataFim);

  if (
    isNaN(inicio.getTime()) ||
    isNaN(fim.getTime())
  ) {

    throw new Error(
      'Datas de vigência inválidas.'
    );
  }

  if (inicio > fim) {

    throw new Error(
      'A data inicial não pode ser maior que a data final.'
    );
  }

  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.LOTES
      );

  if (!sheet) {

    throw new Error(
      'A aba Lotes não existe.'
    );
  }

  const dados =
    sheet
      .getDataRange()
      .getValues();

  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    if (
      String(dados[i][0]).trim() === id
    ) {

      /*
       * A = ID
       * B = Nome
       * C = Data início
       * D = Data fim
       * E = Valor
       * F = Ativo
       * G = Criado em
       */

      sheet
        .getRange(
          i + 1,
          2
        )
        .setValue(
          nome
        );

      sheet
        .getRange(
          i + 1,
          3
        )
        .setValue(
          inicio
        );

      sheet
        .getRange(
          i + 1,
          4
        )
        .setValue(
          fim
        );

      sheet
        .getRange(
          i + 1,
          5
        )
        .setValue(
          valorNumero
        );

      SpreadsheetApp.flush();

      return {

        atualizado: true,

        id:
          id,

        nome:
          nome,

        dataInicio:
          formatarData_(inicio),

        dataFim:
          formatarData_(fim),

        valor:
          valorNumero,

        ativo:
          String(
            dados[i][5] || 'NAO'
          )
            .toUpperCase() === 'SIM',

        alteradoPor:
          sessao.email
      };
    }
  }

  throw new Error(
    'Lote não encontrado.'
  );
}

/* =====================================================
   LOGIN
   ===================================================== */

function fazerLogin_(
  email,
  senha
) {

  if (!email || !senha) {
    throw new Error(
      'Informe o e-mail e a senha.'
    );
  }

  email =
    String(email)
      .trim()
      .toLowerCase();

  senha =
    String(senha);


  const ss =
    SpreadsheetApp.getActiveSpreadsheet();

  if (!ss) {
    throw new Error(
      'Não foi possível acessar a planilha.'
    );
  }


  const sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.ADMINS
    );


  if (!sheet) {
    throw new Error(
      'A aba Admins não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const linha =
      dados[i];


    const id =
      linha[0];

    const nome =
      linha[1];

    const emailPlanilha =
      String(
        linha[2] || ''
      )
        .trim()
        .toLowerCase();

    const senhaHash =
      String(
        linha[3] || ''
      )
        .trim();

    const ativo =
      String(
        linha[4] || ''
      )
        .trim()
        .toUpperCase();


    if (
      emailPlanilha !==
      email
    ) {
      continue;
    }


    if (
      ativo !== 'SIM'
    ) {
      throw new Error(
        'Este administrador está inativo.'
      );
    }


    const hashInformado =
      hashSenha_(
        senha
      );


    if (
      hashInformado !==
      senhaHash
    ) {
      throw new Error(
        'E-mail ou senha inválidos.'
      );
    }


    const token =
      gerarToken_();


    const sessao = {
      id: id,
      nome: nome,
      email: email,
      criadoEm:
        new Date().getTime()
    };


    CacheService
      .getScriptCache()
      .put(
        CONFIG.CACHE_PREFIXO +
          token,
        JSON.stringify(
          sessao
        ),
        CONFIG.SESSAO_DURACAO
      );


    return {
      login: true,

      token: token,

      administrador: {
        id: id,
        nome: nome,
        email: email
      },

      expiracaoSegundos:
        CONFIG.SESSAO_DURACAO
    };
  }


  throw new Error(
    'E-mail ou senha inválidos.'
  );
}



/* =====================================================
   USUÁRIOS ADMINISTRATIVOS
   ===================================================== */

function listarUsuarios_(token) {

  validarSessao_(token);

  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.ADMINS
      );

  if (!sheet) {
    throw new Error(
      'A aba Admins não existe.'
    );
  }

  const dados =
    sheet
      .getDataRange()
      .getValues();

  const usuarios = [];

  for (let i = 1; i < dados.length; i++) {

    if (!dados[i][0]) continue;

    usuarios.push({
      id: dados[i][0],
      nome: dados[i][1] || '',
      email: dados[i][2] || '',
      ativo: dados[i][4] || 'SIM',
      criadoEm: formatarData_(dados[i][5])
    });
  }

  return {
    usuarios: usuarios
  };
}


function criarUsuario_(
  token,
  nome,
  email,
  senha
) {

  const sessao =
    validarSessao_(token);

  nome =
    String(nome || '').trim();

  email =
    String(email || '')
      .trim()
      .toLowerCase();

  senha =
    String(senha || '');

  if (!nome) {
    throw new Error(
      'Informe o nome do usuário.'
    );
  }

  if (!email) {
    throw new Error(
      'Informe o e-mail do usuário.'
    );
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(
      'Informe um e-mail válido.'
    );
  }

  if (senha.length < 6) {
    throw new Error(
      'A senha deve ter pelo menos 6 caracteres.'
    );
  }

  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.ADMINS
      );

  if (!sheet) {
    throw new Error(
      'A aba Admins não existe.'
    );
  }

  const dados =
    sheet
      .getDataRange()
      .getValues();

  for (let i = 1; i < dados.length; i++) {

    const emailExistente =
      String(dados[i][2] || '')
        .trim()
        .toLowerCase();

    if (emailExistente === email) {
      throw new Error(
        'Já existe um usuário com este e-mail.'
      );
    }
  }

  const id =
    gerarId_();

  sheet.appendRow([
    id,
    nome,
    email,
    hashSenha_(senha),
    'SIM',
    new Date()
  ]);

  return {
    criado: true,
    id: id,
    nome: nome,
    email: email,
    criadoPor: sessao.email
  };
}


function alterarSenhaUsuario_(
  token,
  id,
  senha
) {

  const sessao =
    validarSessao_(token);

  id =
    String(id || '').trim();

  senha =
    String(senha || '');

  if (!id) {
    throw new Error(
      'Usuário não informado.'
    );
  }

  if (senha.length < 6) {
    throw new Error(
      'A senha deve ter pelo menos 6 caracteres.'
    );
  }

  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.ADMINS
      );

  if (!sheet) {
    throw new Error(
      'A aba Admins não existe.'
    );
  }

  const dados =
    sheet
      .getDataRange()
      .getValues();

  for (let i = 1; i < dados.length; i++) {

    if (
      String(dados[i][0]) === id
    ) {

      sheet
        .getRange(
          i + 1,
          4
        )
        .setValue(
          hashSenha_(senha)
        );

      return {
        atualizado: true,
        id: id,
        alteradoPor: sessao.email
      };
    }
  }

  throw new Error(
    'Usuário não encontrado.'
  );
}


/* =====================================================
   LOGOUT
   ===================================================== */

function fazerLogout_(
  token
) {

  if (token) {

    CacheService
      .getScriptCache()
      .remove(
        CONFIG.CACHE_PREFIXO +
          token
      );
  }

  return {
    logout: true
  };
}


/* =====================================================
   VALIDAR SESSÃO
   ===================================================== */

function validarSessao_(
  token
) {

  if (!token) {
    throw new Error(
      'Sessão não informada.'
    );
  }


  const cache =
    CacheService
      .getScriptCache()
      .get(
        CONFIG.CACHE_PREFIXO +
          token
      );


  if (!cache) {
    throw new Error(
      'Sessão expirada. Faça login novamente.'
    );
  }


  try {

    return JSON.parse(
      cache
    );

  } catch (erro) {

    throw new Error(
      'Sessão inválida.'
    );
  }
}


/* =====================================================
   DASHBOARD
   ===================================================== */

function obterDashboard_(
  token,
  evento
) {

  validarSessao_(
    token
  );

  evento =
    String(evento || 'MTB2026')
      .trim()
      .toUpperCase();

  const inscricoes =
    obterTodasInscricoes_(
      evento
    );


  let total = 0;
  let pagamentoPendente = 0;
  let pagamentoPago = 0;
  let inscricaoPendente = 0;
  let confirmados = 0;
  let cancelados = 0;
  let arrecadado = 0;
  let aReceber = 0;


  inscricoes.forEach(
    function(item) {

      total++;


      const pagamento =
        normalizarStatus_(
          item.pagamento
        );


      const status =
        normalizarStatus_(
          item.statusInscricao
        );


      if (
        pagamento ===
        'pendente'
      ) {

        pagamentoPendente++;

        aReceber +=
          Number(
            item.valor || 0
          );
      }


      if (
        pagamento ===
        'pago'
      ) {

        pagamentoPago++;

        arrecadado +=
          Number(
            item.valor || 0
          );
      }


      if (
        status ===
        'pendente'
      ) {

        inscricaoPendente++;
      }


      if (
        status ===
        'confirmado'
      ) {

        confirmados++;
      }


      if (
        status ===
        'cancelado'
      ) {

        cancelados++;
      }

    }
  );


  const valorInscricao =
    Number(
      obterConfiguracao_(
        'ValorInscricao'
      )
    ) ||
    CONFIG.VALOR_INSCRICAO_PADRAO;


  return {

    totalInscritos:
      total,

    pagamentos: {

      pendentes:
        pagamentoPendente,

      pagos:
        pagamentoPago
    },

    inscricoes: {

      pendentes:
        inscricaoPendente,

      confirmadas:
        confirmados
    },

    canceladas:
      cancelados,

    financeiro: {

      valorInscricao:
        valorInscricao,

      arrecadado:
        arrecadado,

      aReceber:
        aReceber,

     totalPotencial:
    arrecadado +
    aReceber
    }
  };
}


/* =====================================================
   LISTAR INSCRIÇÕES
   ===================================================== */

function listarInscricoes_(
  token,
  evento
) {

  validarSessao_(
    token
  );

  evento =
    String(evento || 'MTB2026')
      .trim()
      .toUpperCase();

  return {
    evento: evento,
    inscricoes:
      obterTodasInscricoes_(
        evento
      )
  };
}


/* =====================================================
   CONSULTAR INSCRIÇÃO
   ===================================================== */

function consultarInscricao_(
  token,
  id,
  evento
) {

  validarSessao_(
    token
  );


  if (!id) {
    throw new Error(
      'Informe o número da inscrição.'
    );
  }


const encontrada =
  obterInscricaoPorId_(
    id,
    evento
  );


  if (!encontrada) {
    throw new Error(
      'Inscrição não encontrada.'
    );
  }


  /*
   * IMPORTANTE:
   * o token é passado para que cada botão
   * ABRIR receba uma URL autenticada.
   */

  encontrada.arquivos =
    listarArquivosDrive_(
      id,
      token,
      evento
    );


  return encontrada;
}



/* =====================================================
   CADASTRAR INSCRIÇÃO
   ===================================================== */

function validarCPF_(cpf) {
  const digits = String(cpf || '').replace(/\D/g, '');

  if (digits.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false;

  let soma = 0;
  for (let i = 0; i < 9; i++) {
    soma += Number(digits.charAt(i)) * (10 - i);
  }
  let resto = soma % 11;
  const digito1 = resto < 2 ? 0 : 11 - resto;

  if (digito1 !== Number(digits.charAt(9))) return false;

  soma = 0;
  for (let i = 0; i < 10; i++) {
    soma += Number(digits.charAt(i)) * (11 - i);
  }
  resto = soma % 11;
  const digito2 = resto < 2 ? 0 : 11 - resto;

  return digito2 === Number(digits.charAt(10));
}


function cadastrarInscricao_(body) {

  if (!body || !body.token) {
    throw new Error('Sessão não informada.');
  }

  const sessao = validarSessao_(body.token);

  const nome = String(body.nome || '').trim();

  const cpf = String(body.cpf || '').trim();

  const email = String(body.email || '').trim();

  const telefone = String(body.telefone || '').trim();

  const categoria = String(body.categoria || '').trim();

  // CORTESIA
  const cortesia =
    body.cortesia === true ||
    String(body.cortesia || '')
      .trim()
      .toLowerCase() === 'true';

  const pagamento =
    cortesia
      ? 'Pago'
      : String(
          body.pagamento || 'Pendente'
        ).trim();

  const status =
    cortesia
      ? 'Confirmado'
      : String(
          body.status || 'Pendente'
        ).trim();

  const observacaoOriginal =
    String(body.observacao || '')
      .trim();

  const observacao =
    cortesia
      ? (
          observacaoOriginal
            ? 'Cortesia | ' + observacaoOriginal
            : 'Cortesia'
        )
      : observacaoOriginal;

const evento =
  String(body.evento || 'MTB2026')
    .trim()
    .toUpperCase();

if (!/^[A-Z0-9_-]{1,100}$/.test(evento)) throw new Error('Evento inválido.');
  if (!nome) throw new Error('Informe o nome do atleta.');
  if (!cpf) throw new Error('Informe o CPF do atleta.');

  const cpfNumeros = cpf.replace(/\D/g, '');

  if (!validarCPF_(cpfNumeros)) {
    throw new Error('CPF inválido. Informe um CPF válido com 11 dígitos.');
  }

  if (!email) throw new Error('Informe o e-mail do atleta.');
  if (!categoria) throw new Error('Informe a categoria.');

  const permitidosPagamento = [
    'Pendente',
    'Pago',
    'Cancelado'
  ];

  const permitidosStatus = [
    'Pendente',
    'Confirmado',
    'Cancelado'
  ];

  if (permitidosPagamento.indexOf(pagamento) === -1) {
    throw new Error('Status de pagamento inválido.');
  }

  if (permitidosStatus.indexOf(status) === -1) {
    throw new Error('Status da inscrição inválido.');
  }

 const valor =
  cortesia
    ? 0
    : Number(
        body.valor === '' || body.valor === undefined
          ? obterConfiguracao_('ValorInscricao')
          : body.valor
      );

  if (!isFinite(valor) || valor < 0) {
    throw new Error('Valor da inscrição inválido.');
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();

  if (!ss) {
    throw new Error('Não foi possível acessar a planilha.');
  }

  const sheet = ss.getSheetByName(
    CONFIG.SHEETS.INSCRICOES
  );

  if (!sheet) {
    throw new Error('A aba Inscrições não existe.');
  }

  const dados = sheet.getDataRange().getValues();

  const cpfNovo = cpfNumeros;

  for (let i = 1; i < dados.length; i++) {

  const cpfExistente =
    String(
      dados[i][2] || ''
    ).replace(/\D/g, '');

  const eventoExistente =
    String(
      dados[i][22] || 'MTB2026'
    )
      .trim()
      .toUpperCase();

  if (
    cpfNovo &&
    cpfExistente &&
    cpfNovo === cpfExistente &&
    eventoExistente === evento
  ) {
    throw new Error(
      'Já existe uma inscrição cadastrada para este CPF neste evento.'
    );
  }
}

  let maiorNumero = 0;

  for (let i = 1; i < dados.length; i++) {

    const numero = Number(dados[i][0]);

    if (isFinite(numero) && numero > maiorNumero) {
      maiorNumero = numero;
    }
  }

  const numeroInscricao =
    maiorNumero + 1;

  const agora = new Date();

  sheet.appendRow([

  numeroInscricao,              // A - NumeroInscricao
  nome,                         // B - Nome
  cpf,                          // C - CPF
  email,                        // D - Email
  telefone,                     // E - Telefone
  categoria,                    // F - Categoria
  pagamento,                    // G - Pagamento
  status,                       // H - StatusInscricao
  valor,                        // I - Valor
  agora,                        // J - DataInscricao
  observacao,                   // K - Observacao

  '',                           // L - OrderNSU

  cortesia
    ? 'Cortesia'
    : '',                       // M - FormaPagamento

  '',                           // N - TransactionNSU
  '',                           // O - ComprovantePagamento
  '',                           // P - DataPagamento
  '',                           // Q - CheckoutURL
  '',                           // R - DataNascimento
  '',                           // S - Estado
  '',                           // T - Cidade
  '',                           // U - PCD
  '',                           // V - Equipe

  evento,                       // W - Evento

  ''                            // X - EmailPagamentoEnviado

]);

  SpreadsheetApp.flush();

  return {
    criado: true,
    numeroInscricao: numeroInscricao,
    nome: nome,
    cpf: cpf,
    email: email,
    telefone: telefone,
    categoria: categoria,
    pagamento: pagamento,
    statusInscricao: status,
    valor: valor,
    dataInscricao: formatarData_(agora),
    observacao: observacao,
    evento: evento,
    cadastradoPor: sessao.email
  };
}


/* =====================================================
   ALTERAR STATUS
   ===================================================== */

function alterarStatusInscricao_(
  token,
  id,
  novoStatus
) {

  const sessao =
    validarSessao_(
      token
    );


  if (!id) {
    throw new Error(
      'Informe o número da inscrição.'
    );
  }


  if (!novoStatus) {
    throw new Error(
      'Informe o novo status.'
    );
  }


  const permitidos = [
    'Pendente',
    'Confirmado',
    'Cancelado'
  ];


  if (
    permitidos.indexOf(
      String(novoStatus)
    ) === -1
  ) {

    throw new Error(
      'Status de inscrição inválido.'
    );
  }


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.INSCRICOES
      );


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    if (
      String(dados[i][0]) ===
      String(id)
    ) {

      sheet
        .getRange(
          i + 1,
          8
        )
        .setValue(
          novoStatus
        );


      return {

        atualizado: true,

        numeroInscricao:
          id,

        statusInscricao:
          novoStatus,

        alteradoPor:
          sessao.email
      };
    }
  }


  throw new Error(
    'Inscrição não encontrada.'
  );
}


/* =====================================================
   ALTERAR PAGAMENTO
   ===================================================== */

function alterarPagamento_(
  token,
  id,
  novoPagamento
) {

  const sessao =
    validarSessao_(
      token
    );


  if (!id) {
    throw new Error(
      'Informe o número da inscrição.'
    );
  }


  if (!novoPagamento) {
    throw new Error(
      'Informe o status do pagamento.'
    );
  }


  const permitidos = [
    'Pendente',
    'Pago',
    'Cancelado'
  ];


  if (
    permitidos.indexOf(
      String(novoPagamento)
    ) === -1
  ) {

    throw new Error(
      'Status de pagamento inválido.'
    );
  }


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.INSCRICOES
      );


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    if (
      String(dados[i][0]) ===
      String(id)
    ) {

      sheet
        .getRange(
          i + 1,
          7
        )
        .setValue(
          novoPagamento
        );


      return {

        atualizado: true,

        numeroInscricao:
          id,

        pagamento:
          novoPagamento,

        alteradoPor:
          sessao.email
      };
    }
  }


  throw new Error(
    'Inscrição não encontrada.'
  );
}


/* =====================================================
   EDITAR INSCRIÇÃO
   ===================================================== */

function editarInscricao_(body) {

  if (!body || !body.token) {
    throw new Error('Sessão não informada.');
  }

  const sessao = validarSessao_(body.token);
  const id = String(body.id || '').trim();

  if (!id) {
    throw new Error('Informe o número da inscrição.');
  }

  const nome = String(body.nome || '').trim();
  const cpf = String(body.cpf || '').trim();
  const email = String(body.email || '').trim();
  const telefone = String(body.telefone || '').trim();
  const categoria = String(body.categoria || '').trim();
  const observacao = String(body.observacao || '').trim();

  const evento =
  String(body.evento || 'MTB2026')
    .trim()
    .toUpperCase();

if (!/^[A-Z0-9_-]{1,100}$/.test(evento)) throw new Error('Evento inválido.');

  if (!nome) throw new Error('Informe o nome do atleta.');
  if (!cpf) throw new Error('Informe o CPF do atleta.');

  const cpfNumeros = cpf.replace(/\D/g, '');

  if (!validarCPF_(cpfNumeros)) {
    throw new Error('CPF inválido. Informe um CPF válido com 11 dígitos.');
  }

  if (!email) throw new Error('Informe o e-mail do atleta.');
  if (!categoria) throw new Error('Informe a categoria.');

  const valor = Number(body.valor || 0);
  if (!isFinite(valor) || valor < 0) {
    throw new Error('Valor da inscrição inválido.');
  }

  const sheet = SpreadsheetApp
    .getActiveSpreadsheet()
    .getSheetByName(CONFIG.SHEETS.INSCRICOES);

  if (!sheet) throw new Error('A aba Inscrições não existe.');

  const dados = sheet.getDataRange().getValues();

  for (let i = 1; i < dados.length; i++) {

    if (String(dados[i][0]) !== id) continue;

    sheet.getRange(i + 1, 2, 1, 10).setValues([[
      nome,
      cpf,
      email,
      telefone,
      categoria,
      dados[i][6],
      dados[i][7],
      valor,
      dados[i][9],
      observacao
    ]]);

    SpreadsheetApp.flush();
    return obterInscricaoPorId_(id);
  }

  throw new Error('Inscrição não encontrada.');
}


/* =====================================================
   VALIDAR INSCRIÇÃO
   ===================================================== */

function validarInscricao_(token, id) {

  const sessao = validarSessao_(token);

  if (!id) throw new Error('Informe o número da inscrição.');

  const sheet = SpreadsheetApp
    .getActiveSpreadsheet()
    .getSheetByName(CONFIG.SHEETS.INSCRICOES);

  if (!sheet) throw new Error('A aba Inscrições não existe.');

  const dados = sheet.getDataRange().getValues();

  for (let i = 1; i < dados.length; i++) {

    if (String(dados[i][0]) !== String(id)) continue;

    const pagamento = normalizarStatus_(dados[i][6]);

    if (pagamento !== 'pago') {
      throw new Error(
        'Não é possível validar esta inscrição porque o pagamento ainda não está como Pago.'
      );
    }

    sheet.getRange(i + 1, 8).setValue('Confirmado');
    SpreadsheetApp.flush();

    const atualizada = obterInscricaoPorId_(id);
    atualizada.validada = true;
    atualizada.validadaPor = sessao.email;
    return atualizada;
  }

  throw new Error('Inscrição não encontrada.');
}



/* =====================================================
   GOOGLE DRIVE - ESTRUTURA PADRONIZADA POR EVENTO
   Estrutura: EVENTO/MODULO/REGISTRO
   ===================================================== */
function obterPastaEventoModuloRegistro_(evento, modulo, registro, criar) {
  const eventoSeguro = String(evento || "").trim().toUpperCase();
  const modulosPermitidos = { INSCRICOES:"Inscrições", DESPESAS:"Despesas", PATROCINIOS:"Patrocínio", PERCURSO:"Percurso", CHECKLIST:"Checklist", KITS:"Retirada de Kits" };
  const moduloSeguro = String(modulo || "").trim().toUpperCase();
  const registroSeguro = String(registro || "").trim();
  if (!/^[A-Z0-9_-]{1,100}$/.test(eventoSeguro)) throw new Error("Evento inválido para armazenamento do anexo.");
  if (!modulosPermitidos[moduloSeguro]) throw new Error("Módulo inválido para armazenamento do anexo.");
  if (!registroSeguro || registroSeguro.length > 150 || /[\\/]/.test(registroSeguro)) throw new Error("Identificador do registro inválido.");
  const raiz = obterRaizDriveConfigurada_();
  function pasta(parent, nome, criarPasta) {
    const existentes = parent.getFoldersByName(nome);
    if (existentes.hasNext()) {
      const encontrada = existentes.next();
      if (existentes.hasNext()) {
        throw new Error("Há pastas duplicadas com o nome \"" + nome + "\" neste nível do Google Drive. Corrija a duplicidade antes de continuar.");
      }
      return encontrada;
    }
    return criarPasta ? parent.createFolder(nome) : null;
  }
  const pastaEvento = pasta(raiz, eventoSeguro, criar);
  if (!pastaEvento) return null;
  const pastaModulo = pasta(pastaEvento, modulosPermitidos[moduloSeguro], criar);
  if (!pastaModulo) return null;
  return pasta(pastaModulo, registroSeguro, criar);
}

function uploadFotoRetiradaKitWorker_(body) {
  const evento = String(body.eventId || "").trim().toUpperCase();
  const numero = String(body.registrationNumber || "").trim();
  const mime = String(body.mimeType || "").toLowerCase();
  const nome = String(body.fileName || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0,150);
  const base64 = String(body.fileBase64 || "");
  if (!/^[A-Z0-9_-]{1,100}$/.test(evento)) throw new Error("Evento inválido.");
  if (!/^\d+(?:-[12])?$/.test(numero)) throw new Error("Número de inscrição inválido.");
  if (!["image/jpeg","image/png","image/webp"].includes(mime)) throw new Error("Formato de foto não permitido.");
  if (!base64 || base64.length > 7000000) throw new Error("Foto vazia ou acima do limite.");
  const bytes = Utilities.base64Decode(base64);
  if (!bytes.length || bytes.length > 5 * 1024 * 1024) throw new Error("A foto deve ter até 5 MB.");
  const b = bytes.slice(0,12).map(v => (v+256)%256);
  const valid = mime === "image/jpeg" ? b[0]===255 && b[1]===216 && b[2]===255 :
    mime === "image/png" ? b.slice(0,8).join(",")==="137,80,78,71,13,10,26,10" :
    b[0]===82 && b[1]===73 && b[2]===70 && b[3]===70 && String.fromCharCode.apply(null,b.slice(8,12))==="WEBP";
  if (!valid) throw new Error("O conteúdo não corresponde ao formato da foto.");
  const pasta = obterPastaEventoModuloRegistro_(evento,"KITS","Inscrição-"+numero.split("-")[0].padStart(3,"0"),true);
  const blob = Utilities.newBlob(bytes,mime,nome || "retirada-kit.jpg");
  const arquivo = garantirArquivoPrivadoDrive_(pasta.createFile(blob));
  return {fileId:arquivo.getId(),name:arquivo.getName(),mimeType:mime,size:bytes.length};
}

function obterFotoRetiradaKitWorker_(body) {
  const evento = String(body.eventId || "").trim().toUpperCase();
  const numero = String(body.registrationNumber || "").trim();
  const fileId = String(body.fileId || "").trim();
  if (!/^[A-Z0-9_-]{1,100}$/.test(evento) || !/^\d+(?:-[12])?$/.test(numero) || !fileId) throw new Error("Dados da foto inválidos.");
  const pasta = obterPastaEventoModuloRegistro_(evento,"KITS","Inscrição-"+numero.split("-")[0].padStart(3,"0"),false);
  const arquivo = obterArquivoDaPastaRegistro_(pasta,fileId);
  if (!arquivo) throw new Error("Foto não encontrada na pasta da inscrição.");
  const blob = arquivo.getBlob();
  return {base64:Utilities.base64Encode(blob.getBytes()),mimeType:blob.getContentType(),nome:arquivo.getName()};
}

function obterArquivoDaPastaRegistro_(pasta, fileId) {
  if (!pasta || !fileId) return null;
  const arquivos = pasta.getFiles();
  while (arquivos.hasNext()) { const arquivo = arquivos.next(); if (arquivo.getId() === String(fileId)) return arquivo; }
  return null;
}

/* =====================================================
   GOOGLE DRIVE - UPLOAD
   ===================================================== */

/*
 * Recuperação de documentos de inscrição solicitada pelo Worker.
 * O Worker já valida a sessão administrativa, o evento e o vínculo do
 * fileId com a inscrição na tabela registration_documents do D1.
 * Aqui confirmamos novamente que o arquivo está dentro da pasta exata
 * da inscrição. Não exigimos CPF no nome: documentos legados podem ter
 * nomenclaturas diferentes.
 */
/**
 * Aplica a política de compartilhamento privado antes de vincular/entregar
 * qualquer anexo. Em caso de falha, não silencia o erro e registra o ID
 * para recuperação manual; o arquivo nunca é apagado automaticamente.
 */
function garantirArquivoPrivadoDrive_(arquivo) {
  if (!arquivo) throw new Error("Arquivo do Google Drive não foi criado.");
  try {
    arquivo.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.VIEW);
  } catch (erro) {
    const fileId = arquivo.getId();
    Logger.log("FALHA AO REFORÇAR PRIVACIDADE NO DRIVE. Arquivo preservado para conferência: " + fileId + ". Erro: " + (erro && erro.message ? erro.message : erro));
    throw new Error("Não foi possível aplicar a política de acesso privado ao anexo. O arquivo foi preservado para conferência administrativa. ID: " + fileId);
  }
  return arquivo;
}

function obterPastaInscricaoWorker_(evento, numero, criar) {
  // Inscrições de dupla podem chegar como 197-1 / 197-2, mas os anexos
  // dos dois atletas ficam na pasta única da inscrição-base (Inscrição-197).
  const numeroInformado = String(numero || "").trim();
  if (!/^\d+(?:-[12])?$/.test(numeroInformado)) throw new Error("Número da inscrição inválido.");
  const numeroSeguro = numeroInformado.split("-")[0];
  return obterPastaEventoModuloRegistro_(evento, "INSCRICOES", "Inscrição-" + numeroSeguro.padStart(3, "0"), criar);
}

function listarAnexosInscricaoWorker_(body) {
  const numero = String(body.numero || "").trim();
  const folder = obterPastaInscricaoWorker_(body.evento, numero, false);
  if (!folder) return { arquivos: [] };
  const files = folder.getFiles();
  const arquivos = [];
  while (files.hasNext()) {
    const file = files.next();
    // Não ressuscitar no D1 arquivos que foram enviados à lixeira no Drive.
    if (file.isTrashed()) continue;
    arquivos.push({
      fileId: file.getId(),
      nome: file.getName(),
      mimeType: file.getMimeType() || "application/octet-stream",
      tamanho: file.getSize()
    });
  }
  return { arquivos: arquivos };
}

function obterAnexoInscricaoWorker_(body) {
  const numero = String(body.numero || "").trim();
  const fileId = String(body.fileId || "").trim();
  const evento = String(body.evento || "").trim().toUpperCase();
  if (!fileId || !evento || !numero) throw new Error("Arquivo, evento e inscrição são obrigatórios.");

  // O Worker só chama esta função após validar no D1 que o fileId está
  // vinculado a uma registration_documents da inscrição e do evento.
  // Primeiro tentamos a pasta padrão; no reenvio documental, aceitamos
  // também o arquivo pelo ID privado do Drive para compatibilidade com
  // arquivos que tenham sido gravados em uma pasta herdada/alternativa.
  let arquivo = null;
  const folder = obterPastaInscricaoWorker_(evento, numero, false);
  if (folder) {
    const files = folder.getFiles();
    while (files.hasNext()) {
      const candidato = files.next();
      if (candidato.getId() === fileId) {
        arquivo = candidato;
        break;
      }
    }
  }
  if (!arquivo) {
    try {
      arquivo = DriveApp.getFileById(fileId);
      if (arquivo.isTrashed()) arquivo = null;
    } catch (_) {
      arquivo = null;
    }
  }
  if (!arquivo) throw new Error("O arquivo não está disponível no Google Drive.");

  const blob = arquivo.getBlob();
  const mimeType = String(blob.getContentType() || arquivo.getMimeType() || "application/octet-stream").toLowerCase();
  const permitidos = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
  if (!permitidos.includes(mimeType)) throw new Error("Tipo de arquivo não permitido para visualização.");
  const bytes = blob.getBytes();
  return {
    nome: arquivo.getName(),
    mimeType: mimeType,
    tamanho: bytes.length,
    base64: Utilities.base64Encode(bytes)
  };
}

/*
 * Leitura segura de anexos de despesas solicitada exclusivamente pelo Worker.
 * O Worker valida a sessão, o evento e o vínculo do fileId no D1; aqui
 * repetimos a validação do registro e restringimos a busca à pasta da despesa.
 */
function obterAnexoDespesaWorker_(body) {
  const evento = String(body.evento || "").trim().toUpperCase();
  const numero = Number(body.numero || 0);
  const fileId = String(body.fileId || "").trim();

  if (!/^[A-Z0-9_-]{1,100}$/.test(evento) || !Number.isSafeInteger(numero) || numero < 1 || !fileId) {
    throw new Error("Dados do anexo da despesa inválidos.");
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Despesas");
  if (!sheet) throw new Error("A aba Despesas não existe.");

  const ultimaLinha = sheet.getLastRow();
  let encontrada = false;
  if (ultimaLinha >= 2) {
    const registros = sheet.getRange(2, 1, ultimaLinha - 1, 2).getValues();
    for (let i = 0; i < registros.length; i++) {
      if (Number(registros[i][0] || 0) === numero &&
          String(registros[i][1] || "").trim().toUpperCase() === evento) {
        encontrada = true;
        break;
      }
    }
  }
  if (!encontrada) throw new Error("Despesa não encontrada.");

  const nomePasta = "DESPESA-" + String(numero).padStart(3, "0");
  const pasta = obterPastaEventoModuloRegistro_(evento, "DESPESAS", nomePasta, false);
  if (!pasta) throw new Error("Pasta da despesa não encontrada.");

  const arquivo = obterArquivoDaPastaRegistro_(pasta, fileId);
  if (!arquivo || arquivo.isTrashed()) throw new Error("O arquivo não pertence a esta despesa.");

  const blob = arquivo.getBlob();
  const mimeType = String(blob.getContentType() || arquivo.getMimeType() || "application/octet-stream").toLowerCase();
  const permitidos = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
  if (!permitidos.includes(mimeType)) throw new Error("Tipo de arquivo não permitido para visualização.");

  const bytes = blob.getBytes();
  return {
    nome: arquivo.getName(),
    mimeType: mimeType,
    tamanho: bytes.length,
    base64: Utilities.base64Encode(bytes)
  };
}

/*
 * Leitura segura de anexos de patrocínio. Para anexos atuais, o arquivo
 * precisa estar na pasta do recebimento. Para comprovantes legados, o Worker
 * só envia a solicitação após confirmar no D1 o vínculo fileId/evento/recebimento;
 * nesse caso permitimos recuperar o arquivo pelo ID para manter compatibilidade
 * com arquivos antigos que não estejam na estrutura nova de pastas.
 */
function obterAnexoPatrocinioWorker_(body) {
  const evento = String(body.evento || "").trim().toUpperCase();
  const recebimentoId = String(body.recebimentoId || "").trim();
  const fileId = String(body.fileId || "").trim();
  const legado = body.legado === true;

  if (!/^[A-Z0-9_-]{1,100}$/.test(evento) ||
      !recebimentoId || recebimentoId.length > 150 || /[\\/]/.test(recebimentoId) ||
      !fileId) {
    throw new Error("Dados do comprovante de patrocínio inválidos.");
  }

  const pasta = obterPastaEventoModuloRegistro_(evento, "PATROCINIOS", recebimentoId.toUpperCase(), false);
  let arquivo = obterArquivoDaPastaRegistro_(pasta, fileId);

  if (!arquivo && legado) {
    try {
      arquivo = DriveApp.getFileById(fileId);
    } catch (erro) {
      arquivo = null;
    }
  }

  if (!arquivo || arquivo.isTrashed()) {
    throw new Error("O arquivo não pertence a este recebimento de patrocínio ou não está disponível.");
  }

  const blob = arquivo.getBlob();
  const mimeType = String(blob.getContentType() || arquivo.getMimeType() || "application/octet-stream").toLowerCase();
  const permitidos = ["application/pdf", "image/jpeg", "image/png"];
  if (!permitidos.includes(mimeType)) throw new Error("Tipo de arquivo não permitido para visualização.");

  const bytes = blob.getBytes();
  return {
    nome: arquivo.getName(),
    mimeType: mimeType,
    tamanho: bytes.length,
    base64: Utilities.base64Encode(bytes)
  };
}

function obterPastaPercursosWorker_(evento, routeId, criar) {
  const idSeguro = String(routeId || "").trim();
  if (!idSeguro || idSeguro.length > 150 || /[\\/]/.test(idSeguro)) throw new Error("Identificador do percurso inválido.");
  return obterPastaEventoModuloRegistro_(evento, "PERCURSO", "Percurso-" + sanitizarNomeArquivo_(idSeguro), criar);
}

function uploadRouteGpxWorker_(body) {
  const evento = String(body.eventId || "").trim().toUpperCase();
  const routeId = String(body.routeId || "").trim();
  const nomeOriginal = String(body.fileName || "").trim();
  const base64 = String(body.fileBase64 || "").trim();

  if (!evento || !routeId) throw new Error("Evento e percurso são obrigatórios para o GPX.");
  if (!/\.gpx$/i.test(nomeOriginal) || nomeOriginal.length > 180) throw new Error("Selecione um arquivo com extensão .gpx.");
  if (!base64 || base64.length > 7 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new Error("Arquivo GPX vazio, inválido ou maior que 5 MB.");
  }

  let bytes;
  try {
    bytes = Utilities.base64Decode(base64);
  } catch (erro) {
    throw new Error("Não foi possível decodificar o arquivo GPX enviado.");
  }
  if (!bytes.length || bytes.length > 5 * 1024 * 1024) throw new Error("O arquivo GPX deve ter no máximo 5 MB.");
  const xml = Utilities.newBlob(bytes).getDataAsString("UTF-8");
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || !/<(?:[\w.-]+:)?gpx\b/i.test(xml) || !/<\/(?:[\w.-]+:)?gpx\s*>/i.test(xml)) {
    throw new Error("O conteúdo enviado não é um GPX/XML válido.");
  }

  const pasta = obterPastaPercursosWorker_(evento, routeId, true);
  const nomeSeguro = sanitizarNomeArquivo_(nomeOriginal).replace(/\.gpx$/i, "") + ".gpx";
  const nomeFinal = sanitizarNomeArquivo_(routeId) + " - " + nomeSeguro;
  const blob = Utilities.newBlob(bytes, "application/gpx+xml", nomeFinal);
  const arquivo = garantirArquivoPrivadoDrive_(pasta.createFile(blob));
  return {
    fileId: arquivo.getId(),
    nome: arquivo.getName(),
    mimeType: arquivo.getMimeType(),
    tamanho: arquivo.getSize()
  };
}

function obterRouteGpxWorker_(body) {
  const fileId = String(body.fileId || "").trim();
  const evento = String(body.eventId || "").trim().toUpperCase();
  const routeId = String(body.routeId || "").trim();
  if (!fileId || !evento || !routeId) throw new Error("Evento, percurso e arquivo GPX são obrigatórios.");
  const pasta = obterPastaPercursosWorker_(evento, routeId, false);
  const arquivo = obterArquivoDaPastaRegistro_(pasta, fileId);
  if (!arquivo || arquivo.isTrashed()) throw new Error("O arquivo GPX não pertence ao percurso informado.");
  if (!/\.gpx$/i.test(arquivo.getName())) throw new Error("O arquivo solicitado não possui extensão GPX.");

  const blob = arquivo.getBlob();
  const bytes = blob.getBytes();
  return {
    nome: arquivo.getName(),
    mimeType: blob.getContentType() || "application/gpx+xml",
    tamanho: bytes.length,
    base64: Utilities.base64Encode(bytes)
  };
}

function excluirRouteGpxWorker_(body) {
  const fileId = String(body.fileId || "").trim();
  const evento = String(body.eventId || "").trim().toUpperCase();
  const routeId = String(body.routeId || "").trim();
  if (!fileId || !evento || !routeId) throw new Error("Evento, percurso e arquivo GPX são obrigatórios.");
  const pasta = obterPastaPercursosWorker_(evento, routeId, false);
  const arquivo = obterArquivoDaPastaRegistro_(pasta, fileId);
  if (!arquivo || arquivo.isTrashed()) throw new Error("O arquivo GPX não pertence ao percurso informado.");
  // A remoção do vínculo é permitida, mas a exclusão física no Drive está desativada.
  return { preservado: true, fileId, mensagem: "Arquivo preservado no Google Drive." };
}

function uploadAnexoInscricaoViaWorker_(body) {
  const evento = String(body.evento || "").trim().toUpperCase();
  // Aceita tanto o número-base quanto identificadores com sufixo de atleta (ex.: 197-2).
  const numero = Number(String(body.numero || "").split("-")[0]);
  const nomeOriginal = String(body.nome || "documento").trim();
  const mimeType = String(body.mimeType || "application/octet-stream").trim();
  const base64 = String(body.arquivoBase64 || "").trim();
  const tipo = String(body.tipoDocumento || "DOCUMENTO").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,100}$/.test(evento) || !numero || !base64) throw new Error("Dados do documento da inscrição inválidos.");
  if (!["application/pdf","image/jpeg","image/png","image/webp"].includes(mimeType.toLowerCase())) throw new Error("Formato não permitido. Envie PDF, JPG, PNG ou WEBP.");
  if (base64.length > 7 * 1024 * 1024) throw new Error("Arquivo muito grande. O limite é de 5 MB.");
  const bytes = Utilities.base64Decode(base64);
  validarAssinaturaArquivo_(bytes,mimeType);
  validarExtensaoMimeArquivo_(nomeOriginal,mimeType);
  const folder = obterPastaInscricaoWorker_(evento, numero, true);
  const extensao = obterExtensao_(nomeOriginal, mimeType);
  const cpf = String(body.cpf || "").replace(/\D/g, "");
  const atleta = sanitizarNomeArquivo_(body.nomeAtleta || "Atleta");
  const nomeFinal = tipo + " - " + cpf + " - " + atleta + " - " + Date.now() + extensao;
  const blob = Utilities.newBlob(bytes, mimeType, nomeFinal);
  const file = garantirArquivoPrivadoDrive_(folder.createFile(blob));
  return { numero, evento, nome:file.getName(), fileId:file.getId(), mimeType:file.getMimeType(), tamanho:file.getSize(), tipoDocumento:tipo };
}

function uploadArquivo_(
  body
) {

  if (
    !body ||
    !body.token
  ) {

    throw new Error(
      'Sessão não informada.'
    );
  }


  validarSessao_(
    body.token
  );


  const id =
    String(
      body.id || ''
    ).trim();


  const nomeOriginal =
    String(
      body.nome || 'arquivo'
    ).trim();


  const mimeType =
    String(
      body.mimeType ||
      'application/octet-stream'
    ).trim();


  const base64 =
    String(
      body.arquivoBase64 || ''
    ).trim();


  if (!id) {
    throw new Error(
      'Número da inscrição não informado.'
    );
  }


  if (!base64) {
    throw new Error(
      'Arquivo não informado.'
    );
  }


  if (
    base64.length >
    7 * 1024 * 1024
  ) {
    throw new Error('Arquivo muito grande. O limite é de 5 MB.');
  }
  if (!["application/pdf","image/jpeg","image/png","image/webp"].includes(mimeType.toLowerCase())) {
    throw new Error("Formato não permitido. Envie PDF, JPG, PNG ou WEBP.");
  }
  const bytes = Utilities.base64Decode(base64);
  validarAssinaturaArquivo_(bytes,mimeType);
  validarExtensaoMimeArquivo_(nomeOriginal,mimeType);

  const evento = String(body.evento || "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,100}$/.test(evento)) {
    throw new Error("Evento inválido ou não informado.");
  }
  const inscricao = obterInscricaoPorId_(id, evento);


  if (!inscricao) {
    throw new Error(
      'Inscrição não encontrada.'
    );
  }


  try {

    const folder = obterPastaEventoModuloRegistro_(
      evento, "INSCRICOES", "Inscrição-" + String(id).padStart(3, "0"), true
    );


    const extensao =
      obterExtensao_(
        nomeOriginal,
        mimeType
      );


    const cpf =
      String(
        inscricao.cpf || ''
      )
        .replace(
          /\D/g,
          ''
        );


    const nomeAtleta =
      sanitizarNomeArquivo_(
        inscricao.nome ||
        'Atleta'
      );


    const nomeFinal =
      cpf +
      ' - ' +
      nomeAtleta +
      extensao;


    const blob =
      Utilities.newBlob(
        bytes,
        mimeType,
        nomeFinal
      );


    /*
     * O arquivo continua PRIVADO.
     *
     * Não usar setSharing().
     */

    const file = garantirArquivoPrivadoDrive_(folder.createFile(blob));

    // O arquivo permanece privado. A visualização é feita pela rota
    // autenticada do Apps Script, que valida sessão, evento e inscrição.

    const fileId =
      file.getId();



    return {

      sucesso: true,

      mensagem:
        'Arquivo enviado com sucesso.',

      dados: {

        id:
          id,

        nome:
          file.getName(),

        fileId:
          fileId,

        mimeType:
          file.getMimeType(),

        tamanho:
          file.getSize()
      }
    };


  } catch (err) {

    throw new Error(
      'Erro ao salvar no Google Drive: ' +
      err.message
    );
  }
}


/* =====================================================
   GOOGLE DRIVE - LISTAR
   ===================================================== */

function listarArquivosDrive_(
  id,
  token,
  evento
) {

  try {

    const folder = obterPastaEventoModuloRegistro_(
      evento, "INSCRICOES", "Inscrição-" + String(id).padStart(3, "0"), false
    );
    if (!folder) return [];


    const files =
      folder.getFiles();


    const result = [];


    while (
      files.hasNext()
    ) {

      const file =
        files.next();


      const fileId =
        file.getId();

      /*
       * Documentos de inscrição contêm dados pessoais.
       * Mantemos o arquivo PRIVADO e entregamos ao admin
       * somente pela rota autenticada do Web App.
       */
      // Listagem não altera permissões de arquivos existentes. A privacidade
      // de anexos legados depende da revisão manual da raiz e das pastas herdadas.

      // Não gerar URLs do Web App com token de sessão na query string.
      // O painel atual lista e entrega esses arquivos pelo proxy autenticado do Worker.
      const url = '';


      result.push({

        id:
          fileId,

        nome:
          file.getName(),

        url:
          url,

        mimeType:
          file.getMimeType(),

        tamanho:
          file.getSize()
      });
    }


    return result;


  } catch (err) {

    console.log(
      'Erro ao listar arquivos da inscrição ' +
      String(id || '') +
      ' no evento ' +
      String(evento || '') +
      ': ' +
      err.message
    );

    throw new Error(
      'Não foi possível listar os anexos da inscrição. Verifique a configuração e o acesso ao Google Drive. Detalhes: ' +
      err.message
    );
  }
}


/* =====================================================
   GERAR URL PRIVADA
   ===================================================== */

function gerarUrlArquivo_(
  token,
  fileId,
  inscricaoId,
  evento
) {

  const base =
    ScriptApp
      .getService()
      .getUrl();


  if (!base) {
    throw new Error(
      'URL do Web App não disponível.'
    );
  }


  return (
    base +
    '?action=arquivo' +
    '&token=' +
    encodeURIComponent(
      token
    ) +
    '&fileId=' +
    encodeURIComponent(
      fileId
    ) +
    '&inscricaoId=' +
    encodeURIComponent(
      inscricaoId
    ) +
    '&evento=' +
    encodeURIComponent(
      evento || 'MTB2026'
    )
  );
}


/* =====================================================
   VISUALIZAR ARQUIVO PRIVADO
   ===================================================== */

function visualizarArquivoDrive_(
  token,
  fileId,
  inscricaoId,
  modo,
  callback,
  evento
) {

  /*
   * 1. Sessão obrigatória.
   */

  validarSessao_(
    token
  );


  if (!fileId) {

    return paginaArquivoErro_(
      'Arquivo não informado.'
    );
  }


  if (!inscricaoId) {

    return paginaArquivoErro_(
      'Inscrição não informada.'
    );
  }


  try {

    /*
     * 2. Confirma inscrição.
     */

    const inscricao =
      obterInscricaoPorId_(
        inscricaoId,
        evento
      );


    if (!inscricao) {

      return paginaArquivoErro_(
        'Inscrição não encontrada.'
      );
    }


    /*
     * 3. Localiza a pasta correta.
     */

    const folder = obterPastaEventoModuloRegistro_(
      evento, "INSCRICOES", "Inscrição-" + String(inscricaoId).padStart(3, "0"), false
    );
    if (!folder) return paginaArquivoErro_('Pasta da inscrição não encontrada.');


    /*
     * 4. Procura o arquivo somente dentro
     *    da pasta da inscrição.
     *
     * Isso evita que alguém use um fileId
     * de outro arquivo do Drive.
     */

    const files =
      folder.getFiles();


    let file =
      null;


    while (
      files.hasNext()
    ) {

      const candidato =
        files.next();


      if (
        candidato.getId() ===
        String(fileId)
      ) {

        file =
          candidato;

        break;
      }
    }


    if (!file) {

      return paginaArquivoErro_(
        'Arquivo não pertence a esta inscrição.'
      );
    }


    const blob =
      file.getBlob();


    const mimeType =
      blob.getContentType();


    const nome =
      file.getName();


    const permitidos = [

      'application/pdf',

      'image/jpeg',

      'image/png',

      'image/webp',

      'image/gif'

    ];


    if (
      permitidos.indexOf(
        mimeType
      ) === -1
    ) {

      return paginaArquivoErro_(
        'Este tipo de arquivo não pode ser visualizado diretamente.'
      );
    }


    const base64 =
      Utilities.base64Encode(
        blob.getBytes()
      );

    // Entrega os bytes à página principal sem incorporar script.google.com em iframe.
    if (String(modo).toLowerCase() === 'dados') {
      if (!/^filePreviewCallback_[A-Za-z0-9_]+$/.test(String(callback || ''))) {
        return paginaArquivoErro_('Callback inválido.');
      }
      return ContentService.createTextOutput(
        callback + '(' + JSON.stringify({
          nome: nome,
          mimeType: mimeType,
          base64: base64
        }) + ');'
      ).setMimeType(ContentService.MimeType.JAVASCRIPT);
    }


    modo =
      String(
        modo || 'baixar'
      )
        .trim()
        .toLowerCase();

    /*
     * VISUALIZAÇÃO PRIVADA
     *
     * O arquivo continua privado no Drive. A prévia é
     * montada pelo próprio Web App somente depois da
     * validação da sessão e do vínculo com a inscrição.
     */
    if (modo === 'visualizar') {

      const dataUrl =
        'data:' +
        mimeType +
        ';base64,' +
        base64;

      let visualizador = '';

      if (
        mimeType.indexOf('image/') === 0
      ) {

        visualizador =
          '<img class="preview-image" src="' +
          dataUrl +
          '" alt="' +
          escHtmlServer_(nome) +
          '">';

      } else if (
        mimeType === 'application/pdf'
      ) {

        visualizador =
          '<iframe class="preview-pdf" src="' +
          dataUrl +
          '" title="' +
          escHtmlServer_(nome) +
          '"></iframe>';

      }

      const htmlPreview =
        '<!DOCTYPE html>' +
        '<html lang="pt-BR">' +
        '<head>' +
        '<meta charset="UTF-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>' + escHtmlServer_(nome) + '</title>' +
        '<style>' +
        '*{box-sizing:border-box}' +
        'html,body{margin:0;width:100%;height:100%;background:#111;color:#fff;font-family:Arial,Helvetica,sans-serif}' +
        '.top{height:58px;display:flex;align-items:center;justify-content:space-between;gap:14px;padding:0 16px;background:#0b0b0b;border-bottom:1px solid #2b2b2b}' +
        '.name{min-width:0;font-size:13px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
        '.close{flex:0 0 auto;padding:9px 13px;border-radius:8px;background:#a8ff00;color:#111;text-decoration:none;font-size:11px;font-weight:900}' +
        '.viewer{height:calc(100% - 58px);display:flex;align-items:center;justify-content:center;padding:14px}' +
        '.preview-image{display:block;max-width:100%;max-height:100%;object-fit:contain;border-radius:8px}' +
        '.preview-pdf{display:block;width:100%;height:100%;border:0;background:#fff;border-radius:8px}' +
        '</style>' +
        '</head>' +
        '<body>' +
        '<div class="top">' +
        '<div class="name">' + escHtmlServer_(nome) + '</div>' +
        '<a class="close" href="javascript:window.close()">FECHAR</a>' +
        '</div>' +
        '<div class="viewer">' + visualizador + '</div>' +
        '</body>' +
        '</html>';

      return HtmlService
        .createHtmlOutput(
          htmlPreview
        )
        .setTitle(
          'Visualizar - ' +
          nome
        )
        .setXFrameOptionsMode(
          HtmlService
            .XFrameOptionsMode
            .ALLOWALL
        );
    }


    /*
     * V5.1 — DOWNLOAD DIRETO
     *
     * Não usamos o link do Google Drive e não abrimos
     * o visualizador do Drive. O Web App já possui acesso
     * ao arquivo privado e entrega o conteúdo ao navegador
     * como um download local.
     *
     * Isso evita a tela de login do Google e também evita
     * o bloqueio do visualizador PDF do Opera.
     */

    const downloadUrl =
      'data:' +
      mimeType +
      ';base64,' +
      base64;

    const conteudo =
      '<div class="download-card">' +

      '<div class="download-icon">↓</div>' +

      '<h1>Comprovante pronto</h1>' +

      '<p>O download do comprovante será iniciado automaticamente.</p>' +

      '<a id="downloadBtn" class="download-btn" href="#" ' +
      'download="' + escHtmlServer_(nome) + '">' +
      'BAIXAR COMPROVANTE ↓' +
      '</a>' +

      '<p class="hint">Se o download não iniciar, clique no botão acima.</p>' +

      '</div>';


    const base64Js = JSON.stringify(base64);
    const mimeTypeJs = JSON.stringify(mimeType);
    const nomeArquivoJs = JSON.stringify(nome);

    const scriptDownload =
      '<script>' +
      '(function(){' +
      'var b64=' + base64Js + ';' +
      'var mime=' + mimeTypeJs + ';' +
      'var nome=' + nomeArquivoJs + ';' +
      'function baixar(){' +
      'try{' +
      'var bin=atob(b64);' +
      'var len=bin.length;' +
      'var bytes=new Uint8Array(len);' +
      'for(var i=0;i<len;i++){bytes[i]=bin.charCodeAt(i);}' +
      'var blob=new Blob([bytes],{type:mime});' +
      'var url=URL.createObjectURL(blob);' +
      'var a=document.createElement("a");' +
      'a.href=url;' +
      'a.download=nome;' +
      'a.style.display="none";' +
      'document.body.appendChild(a);' +
      'a.click();' +
      'setTimeout(function(){URL.revokeObjectURL(url);a.remove();},3000);' +
      '}catch(e){console.error(e);}' +
      '}' +
      'var botao=document.getElementById("downloadBtn");' +
      'if(botao){botao.addEventListener("click",function(ev){ev.preventDefault();baixar();});}' +
      'setTimeout(baixar,350);' +
      '})();' +
      '</script>';


    const html =

      '<!DOCTYPE html>' +

      '<html lang="pt-BR">' +

      '<head>' +

      '<meta charset="UTF-8">' +

      '<meta name="viewport" content="width=device-width,initial-scale=1">' +

      '<title>' +
      escHtmlServer_(nome) +
      '</title>' +

      '<style>' +

      '*{box-sizing:border-box;}' +

      'html,body{' +
      'margin:0;' +
      'padding:0;' +
      'width:100%;' +
      'height:100%;' +
      'background:#111;' +
      'color:#fff;' +
      'font-family:Arial,Helvetica,sans-serif;' +
      '}' +

      '.topbar{' +
      'position:fixed;' +
      'top:0;' +
      'left:0;' +
      'right:0;' +
      'height:58px;' +
      'z-index:20;' +
      'display:flex;' +
      'align-items:center;' +
      'justify-content:space-between;' +
      'padding:0 18px;' +
      'background:rgba(10,10,10,.97);' +
      'border-bottom:1px solid #292929;' +
      '}' +

      '.title{' +
      'display:flex;' +
      'align-items:center;' +
      'gap:10px;' +
      'min-width:0;' +
      '}' +

      '.title-icon{' +
      'width:34px;' +
      'height:34px;' +
      'display:flex;' +
      'align-items:center;' +
      'justify-content:center;' +
      'border-radius:8px;' +
      'background:#a8ff00;' +
      'color:#111;' +
      'font-weight:900;' +
      '}' +

      '.title-text{' +
      'min-width:0;' +
      '}' +

      '.title-text strong{' +
      'display:block;' +
      'font-size:13px;' +
      'white-space:nowrap;' +
      'overflow:hidden;' +
      'text-overflow:ellipsis;' +
      'max-width:60vw;' +
      '}' +

      '.title-text small{' +
      'display:block;' +
      'margin-top:2px;' +
      'color:#888;' +
      '}' +

      '.back{' +
      'padding:9px 13px;' +
      'border:1px solid #333;' +
      'border-radius:7px;' +
      'background:#1b1b1b;' +
      'color:#fff;' +
      'text-decoration:none;' +
      'font-size:12px;' +
      'font-weight:700;' +
      '}' +

      '.viewer{' +
      'position:absolute;' +
      'top:58px;' +
      'left:0;' +
      'right:0;' +
      'bottom:0;' +
      'display:flex;' +
      'align-items:center;' +
      'justify-content:center;' +
      'padding:20px;' +
      '}' +

      '.download-card{' +
      'width:100%;' +
      'max-width:520px;' +
      'padding:38px 28px;' +
      'text-align:center;' +
      'background:#1b1b1b;' +
      'border:1px solid #303030;' +
      'border-radius:16px;' +
      'box-shadow:0 20px 60px rgba(0,0,0,.35);' +
      '}' +

      '.download-icon{' +
      'width:64px;' +
      'height:64px;' +
      'margin:0 auto 18px;' +
      'display:flex;' +
      'align-items:center;' +
      'justify-content:center;' +
      'border-radius:50%;' +
      'background:#a8ff00;' +
      'color:#111;' +
      'font-size:32px;' +
      'font-weight:900;' +
      '}' +

      '.download-card h1{' +
      'margin:0 0 10px;' +
      'font-size:24px;' +
      '}' +

      '.download-card p{' +
      'margin:0 auto 22px;' +
      'max-width:420px;' +
      'color:#aaa;' +
      'line-height:1.5;' +
      '}' +

      '.download-btn{' +
      'display:inline-flex;' +
      'align-items:center;' +
      'justify-content:center;' +
      'padding:13px 20px;' +
      'border-radius:8px;' +
      'background:#a8ff00;' +
      'color:#111;' +
      'text-decoration:none;' +
      'font-weight:900;' +
      'font-size:13px;' +
      '}' +

      '.download-btn:hover{' +
      'filter:brightness(1.08);' +
      '}' +

      '.download-card .hint{' +
      'margin-top:16px;' +
      'margin-bottom:0;' +
      'font-size:12px;' +
      'color:#777;' +
      '}' +

      '@media(max-width:600px){' +
      '.topbar{padding:0 10px;}' +
      '.title-text strong{max-width:45vw;}' +
      '.title-text small{display:none;}' +
      '}' +

      '</style>' +

      '</head>' +

      '<body>' +

      '<div class="topbar">' +

      '<div class="title">' +

      '<div class="title-icon">📄</div>' +

      '<div class="title-text">' +

      '<strong>' +
      escHtmlServer_(nome) +
      '</strong>' +

      '<small>' +
      'Download do comprovante — Inscrição #' +
      escHtmlServer_(inscricaoId) +
      '</small>' +

      '</div>' +

      '</div>' +

      '<a class="back" href="javascript:history.back()">← VOLTAR</a>' +

      '</div>' +

      '<div class="viewer">' +

      conteudo +

      '</div>' +

      scriptDownload +

      '</body>' +

      '</html>';


    return HtmlService
      .createHtmlOutput(
        html
      )
      .setTitle(
        'Comprovante - ' +
        nome
      )
      .setXFrameOptionsMode(
        HtmlService
          .XFrameOptionsMode
          .ALLOWALL
      );


  } catch (err) {

    return paginaArquivoErro_(
      'Não foi possível abrir o comprovante: ' +
      err.message
    );
  }
}


/* =====================================================
   ERRO AO ABRIR ARQUIVO
   ===================================================== */

function paginaArquivoErro_(
  mensagem
) {

  const html =

    '<!DOCTYPE html>' +

    '<html lang="pt-BR">' +

    '<head>' +

    '<meta charset="UTF-8">' +

    '<meta name="viewport" content="width=device-width,initial-scale=1">' +

    '<title>Comprovante</title>' +

    '<style>' +

    'body{' +
    'margin:0;' +
    'min-height:100vh;' +
    'display:flex;' +
    'align-items:center;' +
    'justify-content:center;' +
    'padding:20px;' +
    'background:#111;' +
    'color:#fff;' +
    'font-family:Arial,Helvetica,sans-serif;' +
    '}' +

    '.card{' +
    'width:100%;' +
    'max-width:480px;' +
    'padding:32px;' +
    'background:#1b1b1b;' +
    'border:1px solid #333;' +
    'border-radius:14px;' +
    'text-align:center;' +
    '}' +

    '.icon{' +
    'width:55px;' +
    'height:55px;' +
    'margin:0 auto 18px;' +
    'display:flex;' +
    'align-items:center;' +
    'justify-content:center;' +
    'border-radius:50%;' +
    'background:#351313;' +
    'color:#ff7777;' +
    'font-size:28px;' +
    '}' +

    'h1{margin:0 0 10px;font-size:20px;}' +

    'p{margin:0;color:#aaa;line-height:1.5;}' +

    'button{' +
    'margin-top:20px;' +
    'padding:10px 17px;' +
    'border:0;' +
    'border-radius:7px;' +
    'background:#a8ff00;' +
    'color:#111;' +
    'font-weight:800;' +
    'cursor:pointer;' +
    '}' +

    '</style>' +

    '</head>' +

    '<body>' +

    '<div class="card">' +

    '<div class="icon">×</div>' +

    '<h1>Não foi possível abrir</h1>' +

    '<p>' +
    escHtmlServer_(mensagem) +
    '</p>' +

    '<button onclick="history.back()">VOLTAR</button>' +

    '</div>' +

    '</body>' +

    '</html>';


  return HtmlService
    .createHtmlOutput(
      html
    )
    .setTitle(
      'Erro ao abrir comprovante'
    );
}


/* =====================================================
   INSCRIÇÃO POR ID
   ===================================================== */

function obterInscricaoPorId_(
  id,
  evento
) {

  const inscricoes =
    obterTodasInscricoes_(
      evento
    );

  return inscricoes.find(
    function(item) {

      return String(
        item.numeroInscricao
      ) ===
      String(id);

    }
  ) || null;
}


/* =====================================================
   TODAS AS INSCRIÇÕES
   ===================================================== */

function obterTodasInscricoes_(evento) {

  evento =
  String(evento || 'MTB2026')
    .trim()
    .toUpperCase();

  const ss =
    SpreadsheetApp.getActiveSpreadsheet();

  if (!ss) {
    throw new Error(
      'Não foi possível acessar a planilha.'
    );
  }


  const sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.INSCRICOES
    );


  if (!sheet) {
    throw new Error(
      'A aba Inscrições não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  const resultado = [];


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const linha =
      dados[i];


    if (!linha[0]) {
      continue;
    }

    const eventoLinha =
  String(
    linha[22] || 'MTB2026'
  )
    .trim()
    .toUpperCase();

if (eventoLinha !== evento) {
  continue;
}


   resultado.push({

  numeroInscricao: linha[0],
  nome: linha[1],
  cpf: linha[2],
  email: linha[3],
  telefone: linha[4],
  categoria: linha[5],
  pagamento: linha[6],
  statusInscricao: linha[7],
  valor: Number(linha[8] || 0),
  dataInscricao: formatarData_(linha[9]),
  observacao: linha[10] || '',
  orderNsu: linha[11] || '',
  formaPagamento: linha[12] || '',
  transactionNsu: linha[13] || '',
  receiptUrl: linha[14] || '',
dataPagamento: linha[15] || '',
checkoutUrl: linha[16] || '',

dataNascimento: linha[17] || '',
  estado: linha[18] || '',
  cidade: linha[19] || '',
pcd: linha[20] || '',
equipe: linha[21] || '',
evento: linha[22] || 'MTB2026'

});
  }


  return resultado;
}


/* =====================================================
   CONFIGURAÇÕES
   ===================================================== */

function obterConfiguracoes_(
  token
) {

  validarSessao_(
    token
  );

  return {
    configuracoes:
      obterTodasConfiguracoes_()
  };
}


function obterTodasConfiguracoes_() {

  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.CONFIG
      );


  if (!sheet) {
    throw new Error(
      'A aba Configurações não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  const resultado = {};


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const chave =
      dados[i][0];


    if (chave) {

      resultado[
        String(chave)
      ] =
        dados[i][1];
    }
  }


  return resultado;
}


function obterConfiguracao_(
  chave
) {

  const configuracoes =
    obterTodasConfiguracoes_();


  return configuracoes[
    chave
  ];
}


/* =====================================================
   ALTERAR CONFIGURAÇÃO
   ===================================================== */

function alterarConfiguracao_(
  token,
  chave,
  valor
) {

  const sessao =
    validarSessao_(
      token
    );


  if (!chave) {
    throw new Error(
      'Informe a configuração.'
    );
  }


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.CONFIG
      );


  if (!sheet) {
    throw new Error(
      'A aba Configurações não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    if (
      String(dados[i][0]) ===
      String(chave)
    ) {

      sheet
        .getRange(
          i + 1,
          2
        )
        .setValue(
          valor
        );


      return {

        atualizado:
          true,

        configuracao:
          chave,

        valor:
          valor,

        alteradoPor:
          sessao.email
      };
    }
  }


  sheet.appendRow([
    chave,
    valor
  ]);


  return {

    atualizado:
      true,

    criada:
      true,

    configuracao:
      chave,

    valor:
      valor,

    alteradoPor:
      sessao.email
  };
}


/* =====================================================
   EXTENSÃO
   ===================================================== */

function validarExtensaoMimeArquivo_(nome, mimeType) {
  const match = String(nome || "").trim().match(/\.([a-z0-9]+)$/i);
  if (!match) return true;
  const extensao = match[1].toLowerCase();
  const permitidas = {
    "application/pdf":["pdf"],
    "image/jpeg":["jpg","jpeg"],
    "image/png":["png"],
    "image/webp":["webp"]
  };
  const mime = String(mimeType || "").trim().toLowerCase();
  if (!permitidas[mime] || permitidas[mime].indexOf(extensao) === -1) {
    throw new Error("A extensão do arquivo não corresponde ao tipo de conteúdo informado.");
  }
  return true;
}

function validarAssinaturaArquivo_(bytes, mimeType) {
  const mime = String(mimeType || "").trim().toLowerCase();
  if (!Array.isArray(bytes) || !bytes.length || bytes.length > 5 * 1024 * 1024) {
    throw new Error("O arquivo deve ter até 5 MB e não pode estar vazio.");
  }
  const byteUnsigned = (valor) => ((Number(valor) % 256) + 256) % 256;
  const comeca = (assinatura) => assinatura.every((valor,index)=>byteUnsigned(bytes[index])===valor);
  const assinaturaValida =
    mime === "application/pdf" ? comeca([0x25,0x50,0x44,0x46,0x2D]) :
    mime === "image/jpeg" ? comeca([0xFF,0xD8,0xFF]) :
    mime === "image/png" ? comeca([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A]) :
    mime === "image/webp" ? comeca([0x52,0x49,0x46,0x46]) && String.fromCharCode.apply(null,bytes.slice(8,12).map(byteUnsigned)) === "WEBP" :
    false;
  if (!assinaturaValida) throw new Error("O conteúdo do arquivo não corresponde ao formato informado.");
  return true;
}

function obterExtensao_(
  nome,
  mimeType
) {

  const match =
    String(
      nome || ''
    )
      .match(
        /(\.[a-z0-9]+)$/i
      );


  if (match) {
    return match[1]
      .toLowerCase();
  }


  const extensoes = {

    'application/pdf':
      '.pdf',

    'image/jpeg':
      '.jpg',

    'image/png':
      '.png',

    'image/webp':
      '.webp',

    'image/gif':
      '.gif'
  };


  return extensoes[
    mimeType
  ] || '';
}


/* =====================================================
   NOME SEGURO
   ===================================================== */

function sanitizarNomeArquivo_(
  nome
) {

  return String(
    nome ||
    'Atleta'
  )
    .trim()
    .replace(
      /[\\/:*?"<>|#]+/g,
      '_'
    )
    .replace(
      /\s+/g,
      ' '
    )
    .substring(
      0,
      120
    );
}


/* =====================================================
   ESCAPAR HTML
   ===================================================== */

function escHtmlServer_(
  valor
) {

  return String(
    valor || ''
  )
    .replace(
      /&/g,
      '&amp;'
    )
    .replace(
      /</g,
      '&lt;'
    )
    .replace(
      />/g,
      '&gt;'
    )
    .replace(
      /"/g,
      '&quot;'
    )
    .replace(
      /'/g,
      '&#039;'
    );
}


/* =====================================================
   CABEÇALHO
   ===================================================== */

function garantirCabecalho_(
  sheet,
  cabecalho
) {

  if (
    sheet.getLastRow() === 0
  ) {

    sheet
      .getRange(
        1,
        1,
        1,
        cabecalho.length
      )
      .setValues([
        cabecalho
      ]);

  } else {

    const atual =
      sheet
        .getRange(
          1,
          1,
          1,
          cabecalho.length
        )
        .getValues()[0];


    let precisaAtualizar =
      false;


    for (
      let i = 0;
      i < cabecalho.length;
      i++
    ) {

      if (
        atual[i] !==
        cabecalho[i]
      ) {

        precisaAtualizar =
          true;

        break;
      }
    }


    if (
      precisaAtualizar
    ) {

      sheet
        .getRange(
          1,
          1,
          1,
          cabecalho.length
        )
        .setValues([
          cabecalho
        ]);
    }
  }


  sheet
    .getRange(
      1,
      1,
      1,
      cabecalho.length
    )
    .setFontWeight(
      'bold'
    );


  sheet.setFrozenRows(
    1
  );
}


/* =====================================================
   HASH SHA-256
   ===================================================== */

function hashSenha_(
  senha
) {

  const bytes =
    Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      String(senha),
      Utilities.Charset.UTF_8
    );


  return bytes
    .map(
      function(byte) {

        const valor =
          byte < 0
            ? byte + 256
            : byte;


        return valor
          .toString(16)
          .padStart(
            2,
            '0'
          );
      }
    )
    .join('');
}



/* =====================================================
   API PÚBLICA - SITE DE INSCRIÇÕES
   =====================================================

   Estas funções usam a mesma planilha do Painel ADM:
   SpreadsheetApp.getActiveSpreadsheet()

   Rotas públicas:
     GET  ?acao=consultar&cpf=...
     GET  ?acao=categorias
     POST {nome, cpf, email, telefone, categoria, ...}

   Também aceita "action" para compatibilidade.
   ===================================================== */

function normalizarCpfPublico_(cpf) {

  return String(cpf || '')
    .replace(/\D/g, '');
}


/* =====================================================
   FORMATAR CPF
   ===================================================== */

function formatarCpfPublico_(cpf) {

  const numeros =
    normalizarCpfPublico_(cpf);

  if (numeros.length !== 11) {
    return numeros;
  }

  return (
    numeros.substring(0, 3) +
    '.' +
    numeros.substring(3, 6) +
    '.' +
    numeros.substring(6, 9) +
    '-' +
    numeros.substring(9, 11)
  );
}


/* =====================================================
   CATEGORIAS PÚBLICAS - MULTI-EVENTOS
   ===================================================== */

function obterCategoriasPublicas_(evento) {

  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.CATEGORIAS
      );

  if (!sheet) {
    throw new Error(
      'A aba Categorias não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  const categorias = [];


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    if (!dados[i][0]) {
      continue;
    }


    /* =============================================
       EVENTO
       F = Evento
       Índice 5
       ============================================= */

    const eventoLinha =
      String(
        dados[i][5] || 'MTB2026'
      )
        .trim()
        .toUpperCase();

    if (
      eventoLinha !== evento
    ) {
      continue;
    }


    /* =============================================
       STATUS
       ============================================= */

    const ativo =
      String(
        dados[i][3] || 'NAO'
      )
        .trim()
        .toUpperCase() === 'SIM';

    if (!ativo) {
      continue;
    }


    categorias.push({

      id:
        String(
          dados[i][0]
        ),

      nome:
        String(
          dados[i][1] || ''
        ),

      idadeMaxima:
        dados[i][2] === '' ||
        dados[i][2] === null
          ? null
          : Number(
              dados[i][2]
            ),

      ativo:
        true,

      evento:
        eventoLinha,

      documentosObrigatorios:
        normalizarDocumentosCategoria_(
          dados[i][6] || ''
        )

    });

  }


  return {
    categorias:
      categorias
  };

}

/* =====================================================
   VALOR DA CATEGORIA
   ===================================================== */

function obterValorCategoriaPublica_(
  categoria
) {

  const nomeBusca =
    String(
      categoria || ''
    ).trim();

  const resultado =
    obterCategoriasPublicas_();

  const lista =
    resultado.categorias || [];

  for (
    let i = 0;
    i < lista.length;
    i++
  ) {

    if (
      String(
        lista[i].nome
      ).trim()
      ===
      nomeBusca
    ) {

      return Number(
        lista[i].valor || 0
      );
    }
  }

  throw new Error(
    'A categoria selecionada não está cadastrada.'
  );
}


/* =====================================================
   CADASTRO PÚBLICO - MULTI-EVENTOS
   ===================================================== */

function obterRotuloDocumentoCategoria_(codigo) {

  const mapa = {
    RG: 'RG',
    CPF: 'CPF',
    CERTIDAO: 'CERTIDAO',
    COMPROVANTE_RESIDENCIA: 'COMPROVANTE-RESIDENCIA'
  };

  return mapa[String(codigo || '').trim().toUpperCase()] || '';
}


function validarESalvarDocumentosPublicos_(numeroInscricao, atleta, documentosObrigatorios, documentosRecebidos, evento) {

  const obrigatorios = normalizarDocumentosCategoria_(documentosObrigatorios);

  if (!obrigatorios.length) {
    return [];
  }

  const recebidos = Array.isArray(documentosRecebidos)
    ? documentosRecebidos
    : [];

  const mapa = {};

  recebidos.forEach(function(doc) {
    if (!doc) return;
    const tipo = String(doc.tipo || '').trim().toUpperCase();
    if (!tipo || mapa[tipo]) return;
    mapa[tipo] = doc;
  });

  obrigatorios.forEach(function(tipo) {
    const doc = mapa[tipo];
    if (!doc || !String(doc.arquivoBase64 || '').trim()) {
      throw new Error('Anexe todos os documentos obrigatórios da categoria antes de concluir a inscrição. Documento ausente: ' + obterRotuloDocumentoCategoria_(tipo) + '.');
    }
  });

  const mimePermitidos = [
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp'
  ];

  const preparados = obrigatorios.map(function(tipo) {
    const doc = mapa[tipo];
    const mimeType = String(doc.mimeType || '').trim().toLowerCase();
    const base64 = String(doc.arquivoBase64 || '').trim();

    if (mimePermitidos.indexOf(mimeType) === -1) {
      throw new Error('Formato inválido para ' + obterRotuloDocumentoCategoria_(tipo) + '. Envie PDF, JPG, PNG ou WEBP.');
    }

    // Aproximação segura: Base64 é ~33% maior que o arquivo binário.
    if (base64.length > 7 * 1024 * 1024) {
      throw new Error('O arquivo de ' + obterRotuloDocumentoCategoria_(tipo) + ' excede o limite de 5 MB.');
    }

    return {
      tipo: tipo,
      rotulo: obterRotuloDocumentoCategoria_(tipo),
      mimeType: mimeType,
      base64: base64,
      nomeOriginal: String(doc.nome || '').trim()
    };
  });

  const folder = obterPastaEventoModuloRegistro_(
    evento, "INSCRICOES", "Inscrição-" + String(numeroInscricao).padStart(3, "0"), true
  );
  const criados = [];

  try {
    preparados.forEach(function(doc) {
      const extensao = obterExtensao_(doc.nomeOriginal, doc.mimeType);
      const nomeAtleta = sanitizarNomeArquivo_(atleta.nome || 'Atleta');
      const cpf = String(atleta.cpf || '').replace(/\D/g, '');
      const nomeFinal = doc.rotulo + ' - ' + cpf + ' - ' + nomeAtleta + extensao;
      const bytes = Utilities.base64Decode(doc.base64);
      validarAssinaturaArquivo_(bytes,doc.mimeType);
      validarExtensaoMimeArquivo_(doc.nomeOriginal,doc.mimeType);
      const blob = Utilities.newBlob(bytes, doc.mimeType, nomeFinal);
      const file = folder.createFile(blob);
      // Registrar antes de aplicar a política: em falha, o helper registra o ID.
      criados.push(file);
      garantirArquivoPrivadoDrive_(file);
    });

    return criados.map(function(file) {
      return {
        id: file.getId(),
        nome: file.getName(),
        mimeType: file.getMimeType(),
        tamanho: file.getSize()
      };
    });

  } catch (erro) {
    // Preserva arquivos já enviados: falha parcial não deve apagar documentos do Drive.
    if (criados.length) {
      Logger.log("UPLOAD PARCIAL DE INSCRIÇÃO. Arquivos preservados no Drive: " +
        criados.map(function(file) { return file.getId(); }).join(", "));
    }
    throw new Error(
      (erro && erro.message ? erro.message : "Não foi possível concluir o envio dos documentos.") +
      (criados.length ? " Os arquivos enviados antes da falha foram preservados no Google Drive e precisam de conferência administrativa." : "")
    );
  }
}


function cadastrarInscricaoPublica_(body) {

  body = body || {};


  const nome =
    String(body.nome || '').trim();

  const cpf =
    String(body.cpf || '').trim();

  const email =
    String(body.email || '').trim();

  const telefone =
    String(body.telefone || '').trim();

  const categoria =
    String(body.categoria || '').trim();

  const dataNascimento =
    String(body.dataNascimento || '').trim();

  const estado =
    String(body.estado || '').trim();

  const cidade =
    String(body.cidade || '').trim();

  const pcd =
    String(body.pcd || '').trim();

  const equipe =
    String(body.equipe || '').trim();


  /* =================================================
     EVENTO
     ================================================= */

  const evento =
    String(
      body.evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  if (!/^[A-Z0-9_-]{1,100}$/.test(evento)) throw new Error('Evento inválido.');


  /* =================================================
     VALIDAÇÕES
     ================================================= */

  if (!nome) {
    throw new Error(
      'Informe o nome do atleta.'
    );
  }


  if (!cpf) {
    throw new Error(
      'Informe o CPF do atleta.'
    );
  }


  const cpfNumeros =
    normalizarCpfPublico_(cpf);


  if (
    cpfNumeros.length !== 11 ||
    !validarCPF_(cpfNumeros)
  ) {

    throw new Error(
      'CPF inválido. Informe um CPF válido.'
    );
  }


  if (!email) {
    throw new Error(
      'Informe o e-mail do atleta.'
    );
  }


  if (!categoria) {
    throw new Error(
      'Selecione uma categoria.'
    );
  }


  /* =================================================
     PLANILHA
     ================================================= */

  const ss =
    SpreadsheetApp
      .getActiveSpreadsheet();


  if (!ss) {

    throw new Error(
      'Não foi possível acessar a planilha.'
    );
  }


  const sheet =
    ss.getSheetByName(
      CONFIG.SHEETS.INSCRICOES
    );


  if (!sheet) {

    throw new Error(
      'A aba Inscrições não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  /* =================================================
     VERIFICA CPF DUPLICADO
     SOMENTE NO MESMO EVENTO
     ================================================= */

  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const cpfExistente =
      normalizarCpfPublico_(
        dados[i][2]
      );


    /* W = Evento */
    const eventoLinha =
      String(
        dados[i][22] || 'MTB2026'
      )
        .trim()
        .toUpperCase();


    if (
      cpfExistente &&
      cpfExistente === cpfNumeros &&
      eventoLinha === evento
    ) {

      return {

        criado:
          false,

        duplicado:
          true,

        cpf_existente:
          true,

        numero_inscricao:
          dados[i][0],

        evento:
          evento,

        mensagem:
          'Já existe uma inscrição cadastrada para este CPF neste evento.'
      };
    }
  }


  /* =================================================
     VALIDAR CATEGORIA DO EVENTO
     ================================================= */

  const categoriasPublicas =
    obterCategoriasPublicas_(
      evento
    );


  const categorias =
    categoriasPublicas &&
    categoriasPublicas.categorias
      ? categoriasPublicas.categorias
      : [];


  let categoriaValida = false;
  let documentosObrigatoriosCategoria = [];


  for (
    let i = 0;
    i < categorias.length;
    i++
  ) {

    if (
      String(
        categorias[i].nome || ''
      )
        .trim()
        .toLowerCase()
      ===
      categoria.toLowerCase()
    ) {

      categoriaValida = true;
      documentosObrigatoriosCategoria = normalizarDocumentosCategoria_(
        categorias[i].documentosObrigatorios || []
      );
      break;
    }
  }


  if (!categoriaValida) {

    throw new Error(
      'A categoria selecionada não está disponível para este evento.'
    );
  }


  /* =================================================
     DOCUMENTOS OBRIGATÓRIOS DA CATEGORIA
     ================================================= */

  const documentosRecebidos =
    Array.isArray(body.documentos)
      ? body.documentos
      : [];

  if (documentosObrigatoriosCategoria.length) {
    const tiposRecebidos = documentosRecebidos
      .filter(function(doc) {
        return doc && String(doc.arquivoBase64 || '').trim();
      })
      .map(function(doc) {
        return String(doc.tipo || '').trim().toUpperCase();
      });

    documentosObrigatoriosCategoria.forEach(function(tipo) {
      if (tiposRecebidos.indexOf(tipo) === -1) {
        throw new Error(
          'Anexe todos os documentos obrigatórios da categoria antes de concluir a inscrição. Documento ausente: ' +
          obterRotuloDocumentoCategoria_(tipo) + '.'
        );
      }
    });
  }


  /* =================================================
     VALOR DO LOTE VIGENTE DO EVENTO
     ================================================= */

  const loteVigente =
    obterLoteVigentePublico_(
      evento
    );


  if (
    !loteVigente ||
    !isFinite(
      Number(
        loteVigente.valor
      )
    ) ||
    Number(
      loteVigente.valor
    ) <= 0
  ) {

    throw new Error(
      'Não existe lote vigente com valor válido para este evento.'
    );
  }


  const valor =
    Number(
      loteVigente.valor
    );


  /* =================================================
     PRÓXIMO NÚMERO
     ================================================= */

  let maiorNumero = 0;


  for (let i = 1; i < dados.length; i++) {
    const eventoLinha = String(dados[i][22] || "MTB2026").trim().toUpperCase();
    const numero = Number(dados[i][0]);
    if (eventoLinha === evento && isFinite(numero) && numero > maiorNumero) maiorNumero = numero;
  }


  const numeroInscricao =
    maiorNumero + 1;


  const agora =
    new Date();


  /* =================================================
     SALVA DOCUMENTOS ANTES DE CRIAR A INSCRIÇÃO
     Se algum obrigatório falhar, a inscrição não é criada.
     ================================================= */

  const documentosSalvos =
    validarESalvarDocumentosPublicos_(
      numeroInscricao,
      {
        nome: nome,
        cpf: cpfNumeros
      },
      documentosObrigatoriosCategoria,
      documentosRecebidos,
      evento
    );


  /* =================================================
     CRIA CHECKOUT INFINITEPAY
     ================================================= */

  let checkout;

  try {
    checkout =
      criarCheckoutInfinitePay_(
        numeroInscricao,
        valor,
        {
          nome:
            nome,

          email:
            email,

          telefone:
            telefone
        },
        evento
      );
  } catch (erroCheckout) {
    // Não descarta documentos quando o checkout falha; preserva para conferência.
    Logger.log("CHECKOUT NÃO CRIADO. Documentos de inscrição preservados no Drive: " +
      documentosSalvos.map(function(doc) { return doc.id; }).join(", "));
    throw new Error(
      (erroCheckout && erroCheckout.message ? erroCheckout.message : "Não foi possível criar o checkout.") +
      " Os documentos enviados foram preservados no Google Drive e precisam de conferência administrativa."
    );
  }


  const checkoutUrl =
    String(
      checkout &&
      checkout.url
        ? checkout.url
        : ''
    ).trim();


  if (!checkoutUrl) {
    // Preserva os documentos mesmo sem URL de checkout.
    Logger.log("CHECKOUT SEM URL. Documentos de inscrição preservados no Drive: " +
      documentosSalvos.map(function(doc) { return doc.id; }).join(", "));
    throw new Error(
      'A InfinitePay não retornou uma URL de pagamento válida. Os documentos enviados foram preservados no Google Drive e precisam de conferência administrativa.'
    );
  }


  /* =================================================
     ORDER NSU
     ================================================= */

  const prefixoOrderNsu =
    evento === 'TRAIL2026'
      ? 'TRAIL-2026-'
      : 'MTB-2026-';


  const orderNsu =
    String(
      checkout.order_nsu ||
      (
        prefixoOrderNsu +
        String(
          numeroInscricao
        )
      )
    ).trim();


  /* =================================================
     GRAVA INSCRIÇÃO

     A = NumeroInscricao
     B = Nome
     C = CPF
     D = Email
     E = Telefone
     F = Categoria
     G = Pagamento
     H = StatusInscricao
     I = Valor
     J = DataInscricao
     K = Observacao
     L = OrderNSU
     M = FormaPagamento
     N = TransactionNSU
     O = ComprovantePagamento
     P = DataPagamento
     Q = CheckoutURL
     R = DataNascimento
     S = Estado
     T = Cidade
     U = PCD
     V = Equipe
     W = Evento
     X = EmailPagamentoEnviado
     ================================================= */

  sheet.appendRow([
  numeroInscricao,                    // A - NumeroInscricao
  nome,                               // B - Nome
  formatarCpfPublico_(cpfNumeros),    // C - CPF
  email,                              // D - Email
  telefone,                           // E - Telefone
  categoria,                          // F - Categoria
  'Pendente',                         // G - Pagamento
  'Pendente',                         // H - StatusInscricao
  valor,                              // I - Valor
  agora,                              // J - DataInscricao
  '',                                 // K - Observacao
  orderNsu,                           // L - OrderNSU
  '',                                 // M - FormaPagamento
  '',                                 // N - TransactionNSU
  '',                                 // O - ComprovantePagamento
  '',                                 // P - DataPagamento
  checkoutUrl,                        // Q - CheckoutURL
  dataNascimento,                     // R - DataNascimento
  estado,                             // S - Estado
  cidade,                             // T - Cidade
  pcd,                                // U - PCD
  equipe,                             // V - Equipe
  evento,                             // W - Evento
  ''                                  // X - EmailPagamentoEnviado
]);


  SpreadsheetApp.flush();


  /* =================================================
     RETORNO
     ================================================= */

  return {

    criado:
      true,

    numeroInscricao:
      numeroInscricao,

    numero_inscricao:
      numeroInscricao,

    nome:
      nome,

    cpf:
      formatarCpfPublico_(
        cpfNumeros
      ),

    email:
      email,

    telefone:
      telefone,

    categoria:
      categoria,

    pagamento:
      'Pendente',

    statusInscricao:
      'Pendente',

    valor:
      valor,

    dataInscricao:
      formatarData_(
        agora
      ),

    evento:
      evento,

    order_nsu:
      orderNsu,

    checkout_url:
      checkoutUrl,

    documentosRecebidos:
      documentosSalvos.length,

    mensagem:
      'Inscrição criada. Redirecionando para o pagamento.'
  };
}


/* =====================================================
   OBTER URL DO CHECKOUT DA INSCRIÇÃO
   ===================================================== */

function obterCheckoutUrlDaLinha_(linha) {

  linha = linha || [];

  /*
   * Estrutura atual:
   * P = DataPagamento
   * Q = CheckoutURL
   */

  const checkoutAtual =
    String(
      linha[16] || ''
    ).trim();

  if (
    checkoutAtual &&
    /^https?:\/\//i.test(
      checkoutAtual
    )
  ) {
    return checkoutAtual;
  }

  /*
   * Compatibilidade com registros antigos
   * que eventualmente salvaram o objeto inteiro
   * na coluna P.
   */

  const legado =
    String(
      linha[15] || ''
    ).trim();

  if (!legado) {
    return '';
  }

  const encontrado =
    legado.match(
      /url\s*=\s*(https?:\/\/[^,\s}]+)/i
    );

  if (
    encontrado &&
    encontrado[1]
  ) {
    return encontrado[1].trim();
  }

  if (
    /^https?:\/\//i.test(
      legado
    )
  ) {
    return legado;
  }

  return '';
}


/* =====================================================
   CONSULTAR INSCRIÇÃO PELO CPF
   ===================================================== */

function consultarInscricaoPublica_(cpf, evento) {

  const cpfBusca =
    normalizarCpfPublico_(cpf);

  evento =
    String(
      evento || 'MTB2026'
    )
      .trim()
      .toUpperCase();


  if (cpfBusca.length !== 11) {

    return {
      encontrado: false,
      cpf_existente: false,
      mensagem:
        'Informe um CPF com 11 dígitos.'
    };
  }


  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.INSCRICOES
      );


  if (!sheet) {

    throw new Error(
      'A aba Inscrições não existe.'
    );
  }


  const dados =
    sheet
      .getDataRange()
      .getValues();


  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    const cpfLinha =
      normalizarCpfPublico_(
        dados[i][2]
      );


    /*
     * Coluna W = Evento
     *
     * Inscrições antigas sem evento
     * são consideradas MTB2026.
     */
    const eventoLinha =
      String(
        dados[i][22] || 'MTB2026'
      )
        .trim()
        .toUpperCase();


    if (
      cpfLinha &&
      cpfLinha === cpfBusca &&
      eventoLinha === evento
    ) {

      return {

        encontrado: true,
        cpf_existente: true,

        cpf:
          formatarCpfPublico_(
            dados[i][2]
          ),

        numero_inscricao:
          dados[i][0],

        nome:
          dados[i][1],

        categoria:
          dados[i][5],

        pagamento:
          dados[i][6],

        status:
          dados[i][7],

        valor:
          Number(
            dados[i][8] || 0
          ),

        data_inscricao:
          formatarData_(
            dados[i][9]
          ),

        checkout_url:
          String(
            dados[i][16] || ''
          ).trim(),

        dataNascimento:
          String(
            dados[i][17] || ''
          ).trim(),

        estado:
          String(
            dados[i][18] || ''
          ).trim(),

        cidade:
          String(
            dados[i][19] || ''
          ).trim(),

        pcd:
          String(
            dados[i][20] || ''
          ).trim(),

        equipe:
          String(
            dados[i][21] || ''
          ).trim(),

        evento:
          eventoLinha

      };
    }
  }


  return {

    encontrado: false,
    cpf_existente: false,

    mensagem:
      'CPF não encontrado. Não localizamos uma inscrição para este CPF.'
  };
}

/* =====================================================
   CONSULTAR INSCRIÇÃO PELO ORDER NSU
   ===================================================== */

function consultarInscricaoPublicaPorOrder_(orderNsu) {

  const busca =
    String(
      orderNsu || ''
    ).trim();

  if (!busca) {

    return {
      encontrado: false,
      mensagem:
        'Order NSU não informado.'
    };
  }

  const sheet =
    SpreadsheetApp
      .getActiveSpreadsheet()
      .getSheetByName(
        CONFIG.SHEETS.INSCRICOES
      );

  if (!sheet) {

    throw new Error(
      'A aba Inscrições não existe.'
    );
  }

  const dados =
    sheet
      .getDataRange()
      .getValues();

  for (
    let i = 1;
    i < dados.length;
    i++
  ) {

    /*
     * Coluna L = Order NSU
     * Índice 11
     */

    const orderLinha =
      String(
        dados[i][11] || ''
      ).trim();

    if (
      orderLinha &&
      orderLinha === busca
    ) {

      return {

        encontrado: true,
        cpf_existente: true,

        cpf:
          formatarCpfPublico_(
            dados[i][2]
          ),

        numero_inscricao:
          dados[i][0],

        nome:
          dados[i][1],

        categoria:
          dados[i][5],

        pagamento:
          dados[i][6],

        status:
          dados[i][7],

        valor:
          Number(
            dados[i][8] || 0
          ),

        data_inscricao:
          formatarData_(
            dados[i][9]
          ),

        order_nsu:
          String(
            dados[i][11] || ''
          ).trim(),

        forma_pagamento:
          String(
            dados[i][12] || ''
          ).trim(),

        transaction_nsu:
          String(
            dados[i][13] || ''
          ).trim(),

        receipt_url:
          String(
            dados[i][14] || ''
          ).trim(),

      checkout_url:
  String(
    dados[i][16] || ''
  ).trim(),

dataNascimento:
  String(
    dados[i][17] || ''
  ).trim(),

estado:
  String(
    dados[i][18] || ''
  ).trim(),

cidade:
  String(
    dados[i][19] || ''
  ).trim(),

pcd:
  String(
    dados[i][20] || ''
  ).trim(),

equipe:
  String(
    dados[i][21] || ''
  ).trim()
      };
    }
  }

  return {

    encontrado: false,

    cpf_existente: false,

    order_nsu:
      busca,

    mensagem:
      'Inscrição não encontrada para este pagamento.'
  };
}

/* =====================================================
   TOKEN
   ===================================================== */

function gerarToken_() {

  return (
    Utilities
      .getUuid()
      .replace(
        /-/g,
        ''
      ) +

    Utilities
      .getUuid()
      .replace(
        /-/g,
        ''
      )
  );
}


/* =====================================================
   ID
   ===================================================== */

function gerarId_() {

  return Utilities
    .getUuid()
    .substring(
      0,
      8
    )
    .toUpperCase();
}


/* =====================================================
   NORMALIZAR STATUS
   ===================================================== */

function normalizarStatus_(
  valor
) {

  return String(
    valor || ''
  )
    .trim()
    .toLowerCase()
    .normalize(
      'NFD'
    )
    .replace(
      /[\u0300-\u036f]/g,
      ''
    );
}


/* =====================================================
   FORMATAR DATA
   ===================================================== */

function formatarData_(
  valor
) {

  if (!valor) {
    return '';
  }


  if (
    Object.prototype
      .toString
      .call(valor) ===
    '[object Date]'
  ) {

    return Utilities
      .formatDate(
        valor,
        Session
          .getScriptTimeZone(),
        'dd/MM/yyyy HH:mm'
      );
  }


  return String(
    valor
  );
}


/* =====================================================
   LER BODY
   ===================================================== */

function obterBody_(
  e
) {

  if (!e) {
    return {};
  }


  if (
    e.postData &&
    e.postData.contents
  ) {

    const conteudo =
      e.postData.contents;


    try {

      return JSON.parse(
        conteudo
      );

    } catch (erro) {

      // Continua para parâmetros.
    }
  }


  return e.parameter || {};
}


/* =====================================================
   RESPOSTA JSON
   ===================================================== */

function resposta_(
  sucesso,
  dados,
  mensagem
) {

  const resultado = {
    sucesso:
      sucesso
  };


  if (
    dados !== undefined
  ) {

    resultado.dados =
      dados;
  }


  if (mensagem) {

    resultado.mensagem =
      mensagem;
  }


  return ContentService
    .createTextOutput(
      JSON.stringify(
        resultado
      )
    )
    .setMimeType(
      ContentService
        .MimeType
        .JSON
    );
    /**
 * TESTE WEBHOOK INFINITEPAY
 * Não altera nenhuma inscrição.
 */
function testarWebhookInfinitePay_(e) {
  Logger.log(JSON.stringify(e));
}


/* =====================================================
   TESTE - CHECKOUT INFINITEPAY
   ===================================================== */

function testarCheckoutInfinitePay() {

  const handle = 'caioforte';

  const numeroInscricao = 999999;

  const orderNsu =
    'TESTE-MTB-' +
    Utilities.getUuid();

  const valor = 10.00;

  const payload = {

    handle: handle,

    order_nsu: orderNsu,

    items: [

      {
        quantity: 1,

        price: Math.round(
          valor * 100
        ),

        description:
          'TESTE - Inscrição Itaitinga MTB Race 2026'
      }

    ],

    customer: {

      name:
        'Participante Teste',

      email:
        'teste@exemplo.com',

      phone_number:
        '+5585999999999'

    }

  };


  const options = {

    method: 'post',

    contentType:
      'application/json',

    payload:
      JSON.stringify(
        payload
      ),

    muteHttpExceptions:
      true

  };


  const resposta =
    UrlFetchApp.fetch(

      'https://api.checkout.infinitepay.io/links',

      options

    );


  const codigo =
    resposta.getResponseCode();

  const texto =
    resposta.getContentText();


  Logger.log(
    'HTTP: ' + codigo
  );

  Logger.log(
    'Resposta InfinitePay: ' +
    texto
  );


  if (
    codigo < 200 ||
    codigo >= 300
  ) {

    throw new Error(

      'Erro ao criar checkout InfinitePay. ' +
      'HTTP ' +
      codigo +
      ': ' +
      texto

    );

  }


  const resultado =
    JSON.parse(
      texto
    );


  if (
    !resultado.url
  ) {

    throw new Error(

      'A InfinitePay não retornou a URL do checkout. ' +
      texto

    );

  }


  Logger.log(
    'CHECKOUT GERADO:'
  );

  Logger.log(
    resultado.url
  );


  return resultado.url;
}

function testeInfinitePay() {
  Logger.log('TESTE OK');
}

}

/* =====================================================
   MIGRAÇÃO - ESTRUTURA MULTI-EVENTOS
   Executar apenas para preparar a estrutura inicial
   ===================================================== */

function prepararEstruturaMultiEventos_() {

  const ss =
    SpreadsheetApp.getActiveSpreadsheet();


  /* =================================================
     INSCRIÇÕES
     X = Evento
     ================================================= */

  const inscricoes =
    ss.getSheetByName(
      CONFIG.SHEETS.INSCRICOES
    );

  if (inscricoes) {

    // W = coluna 23
inscricoes
  .getRange(1, 23)
  .setValue('Evento');

    const ultimaLinha =
      inscricoes.getLastRow();

    if (ultimaLinha >= 2) {

      const range =
  inscricoes.getRange(
    2,
    23,
    ultimaLinha - 1,
    1
  );

      const valores =
        range.getValues();

      const novos =
        valores.map(linha => [
          String(linha[0] || '').trim()
            ? linha[0]
            : 'MTB2026'
        ]);

      range.setValues(novos);
    }
  }


  /* =================================================
     LOTES
     H = Evento
     ================================================= */

  const lotes =
    ss.getSheetByName(
      CONFIG.SHEETS.LOTES
    );

  if (lotes) {

    // H = coluna 8
    lotes
      .getRange(1, 8)
      .setValue('Evento');

    const ultimaLinha =
      lotes.getLastRow();

    if (ultimaLinha >= 2) {

      const range =
        lotes.getRange(
          2,
          8,
          ultimaLinha - 1,
          1
        );

      const valores =
        range.getValues();

      const novos =
        valores.map(linha => [
          String(linha[0] || '').trim()
            ? linha[0]
            : 'MTB2026'
        ]);

      range.setValues(novos);
    }
  }


  /* =================================================
     CATEGORIAS
     F = Evento
     ================================================= */

  const categorias =
    ss.getSheetByName(
      CONFIG.SHEETS.CATEGORIAS
    );

  if (categorias) {

    // F = coluna 6
    categorias
      .getRange(1, 6)
      .setValue('Evento');

    const ultimaLinha =
      categorias.getLastRow();

    if (ultimaLinha >= 2) {

      const range =
        categorias.getRange(
          2,
          6,
          ultimaLinha - 1,
          1
        );

      const valores =
        range.getValues();

      const novos =
        valores.map(linha => [
          String(linha[0] || '').trim()
            ? linha[0]
            : 'MTB2026'
        ]);

      range.setValues(novos);
    }
  }


  SpreadsheetApp.flush();

  return {
    sucesso: true,
    mensagem:
      'Estrutura multi-eventos preparada com sucesso.'
  };

}


/* =====================================================
   CONTEÚDO DO SITE EM JSON / GITHUB
   =====================================================
   Propriedades necessárias em Configurações do projeto
   > Propriedades do script:
     GITHUB_TOKEN
     GITHUB_OWNER
     GITHUB_REPO_MTB
     GITHUB_REPO_TRAIL
   Opcional:
     GITHUB_BRANCH (padrão: main)
   ===================================================== */

function githubConfig_() {
  const props = PropertiesService.getScriptProperties();
  return {
    token: String(props.getProperty('GITHUB_TOKEN') || '').trim(),
    owner: String(props.getProperty('GITHUB_OWNER') || '').trim(),
    repoMtb: String(props.getProperty('GITHUB_REPO_MTB') || '').trim(),
    repoTrail: String(props.getProperty('GITHUB_REPO_TRAIL') || '').trim(),
    branch: String(props.getProperty('GITHUB_BRANCH') || 'main').trim()
  };
}

function githubRepoEvento_(evento, cfg) {
  const ev = String(evento || '').trim().toUpperCase();
  if (ev === 'MTB2026') return cfg.repoMtb;
  if (ev === 'TRAIL2026') return cfg.repoTrail;
  throw new Error('Evento inválido para configuração do site.');
}

function githubRequest_(url, options) {
  const cfg = githubConfig_();
  if (!cfg.owner) throw new Error('Configure GITHUB_OWNER nas Propriedades do script.');
  if (!cfg.token) throw new Error('Configure GITHUB_TOKEN nas Propriedades do script.');

  const opts = Object.assign({}, options || {});
  opts.muteHttpExceptions = true;
  opts.headers = Object.assign({}, opts.headers || {}, {
    'Authorization': 'Bearer ' + cfg.token,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  });

  const response = UrlFetchApp.fetch(url, opts);
  const status = response.getResponseCode();
  const text = response.getContentText();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch (e) {}

  if (status < 200 || status >= 300) {
    const detalhe = json && json.message ? json.message : ('HTTP ' + status);
    throw new Error('GitHub: ' + detalhe);
  }
  return json;
}

function obterConfiguracaoSiteArquivo_(token, evento) {
  validarSessao_(token);
  const cfg = githubConfig_();
  const repo = githubRepoEvento_(evento, cfg);
  if (!repo) {
    throw new Error(
      String(evento || '').toUpperCase() === 'TRAIL2026'
        ? 'Configure GITHUB_REPO_TRAIL nas Propriedades do script.'
        : 'Configure GITHUB_REPO_MTB nas Propriedades do script.'
    );
  }

  const url = 'https://api.github.com/repos/' + encodeURIComponent(cfg.owner) + '/' +
    encodeURIComponent(repo) + '/contents/data/evento.json?ref=' + encodeURIComponent(cfg.branch);
  const arquivo = githubRequest_(url, { method: 'get' });
  const conteudo = Utilities.newBlob(
    Utilities.base64Decode(String(arquivo.content || '').replace(/\s/g, ''))
  ).getDataAsString('UTF-8');
  const dados = JSON.parse(conteudo || '{}');
  dados._sha = arquivo.sha || '';
  return dados;
}

function salvarConfiguracaoSiteArquivo_(token, dados) {
  validarSessao_(token);
  const cfg = githubConfig_();
  const evento = String(dados.evento || '').trim().toUpperCase();
  const repo = githubRepoEvento_(evento, cfg);
  if (!repo) {
    throw new Error(
      evento === 'TRAIL2026'
        ? 'Configure GITHUB_REPO_TRAIL nas Propriedades do script.'
        : 'Configure GITHUB_REPO_MTB nas Propriedades do script.'
    );
  }

  const urlBase = 'https://api.github.com/repos/' + encodeURIComponent(cfg.owner) + '/' +
    encodeURIComponent(repo) + '/contents/data/evento.json';

  let sha = '';
  try {
    const atual = githubRequest_(urlBase + '?ref=' + encodeURIComponent(cfg.branch), { method: 'get' });
    sha = atual.sha || '';
  } catch (e) {
    if (String(e.message || '').indexOf('Not Found') === -1) throw e;
  }

  const config = {
    evento: evento,
    nomeEvento: String(dados.nomeEvento || '').trim(),
    modalidade: String(dados.modalidade || '').trim(),
    dataEvento: String(dados.dataEvento || '').trim(),
    horario: String(dados.horario || '').trim(),
    cidade: String(dados.cidade || '').trim(),
    estado: String(dados.estado || '').trim().toUpperCase(),
    distancia: String(dados.distancia || '').trim(),
    altimetria: String(dados.altimetria || '').trim(),
    heroLinhaSuperior: String(dados.heroLinhaSuperior || '').trim(),
    heroTitulo: String(dados.heroTitulo || '').trim(),
    heroDestaque: String(dados.heroDestaque || '').trim(),
    localExtenso: String(dados.localExtenso || '').trim(),
    heroDescricao: String(dados.heroDescricao || '').trim(),
    regulamento: String(dados.regulamento || '').trim()
  };

  const jsonTexto = JSON.stringify(config, null, 2) + '\n';
  const payload = {
    message: 'Atualiza conteúdo do site - ' + evento,
    content: Utilities.base64Encode(jsonTexto, Utilities.Charset.UTF_8),
    branch: cfg.branch
  };
  if (sha) payload.sha = sha;

  githubRequest_(urlBase, {
    method: 'put',
    contentType: 'application/json',
    payload: JSON.stringify(payload)
  });

  return {
    sucesso: true,
    mensagem: 'Arquivo data/evento.json atualizado no GitHub.',
    evento: evento,
    repositorio: repo
  };
}


/**
 * Inventário de produção do Drive para reconciliação de anexos.
 * Somente leitura. Exige APP_ENV=PRODUCAO antes de obter qualquer pasta.
 * Pastas ausentes são marcadas como incompletas; duplicatas/limites geram erro.
 */
function reconciliarInventarioAnexosWorker_(body) {
  const props = PropertiesService.getScriptProperties();
  const ambiente = String(props.getProperty("APP_ENV") || "").trim().toUpperCase();
  if (ambiente !== "PRODUCAO") throw new Error("A reconciliação de anexos só pode ser executada no Apps Script de produção.");
  const evento = String(body.evento || "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,100}$/.test(evento)) throw new Error("Evento inválido para inventário.");
  const raiz = obterRaizDriveConfigurada_();
  const modulos = {
    INSCRICOES: "Inscrições",
    DESPESAS: "Despesas",
    PATROCINIOS: "Patrocínio",
    PERCURSO: "Percurso",
    CHECKLIST: "Checklist"
  };
  const MAX_FOLDERS = 3000;
  const MAX_FILES = 5000;
  let foldersVisited = 0;
  let filesVisited = 0;
  const driveFiles = [];
  const anomalies = [];
  const moduleStatus = {};

  function children(parent, name) {
    const iterator = parent.getFoldersByName(name);
    if (!iterator.hasNext()) return null;
    const folder = iterator.next();
    if (iterator.hasNext()) throw new Error("Pastas duplicadas: " + name + ". Inventário interrompido.");
    foldersVisited++;
    if (foldersVisited > MAX_FOLDERS) throw new Error("Limite de pastas excedido; inventário incompleto.");
    return folder;
  }
  function allFolders(parent) {
    const iterator = parent.getFolders();
    const result = [];
    const names = Object.create(null);
    while (iterator.hasNext()) {
      const folder = iterator.next();
      foldersVisited++;
      if (foldersVisited > MAX_FOLDERS) throw new Error("Limite de pastas excedido; inventário incompleto.");
      const name = String(folder.getName() || "");
      if (names[name]) throw new Error("Pastas duplicadas no mesmo nível: " + name + ". Inventário interrompido.");
      names[name] = true;
      result.push(folder);
    }
    return result;
  }
  function appendFiles(folder, moduleName, recordId) {
    const iterator = folder.getFiles();
    while (iterator.hasNext()) {
      const file = iterator.next();
      if (!file || file.isTrashed()) continue;
      filesVisited++;
      if (filesVisited > MAX_FILES) throw new Error("Limite de arquivos excedido; inventário incompleto.");
      driveFiles.push({
        eventId: evento,
        module: moduleName,
        recordId: recordId,
        fileId: file.getId(),
        fileName: file.getName()
      });
    }
  }

  const eventoFolder = children(raiz, evento);
  if (!eventoFolder) {
    Object.keys(modulos).forEach(key => moduleStatus[key] = { complete:false, reason:"Pasta do evento ausente." });
    return { eventId:evento, source:"DRIVE_PRODUCAO", readOnly:true, complete:false, modules:moduleStatus, driveFiles:[], anomalies };
  }

  for (const moduleName of Object.keys(modulos)) {
    const moduleFolder = children(eventoFolder, modulos[moduleName]);
    if (!moduleFolder) {
      moduleStatus[moduleName] = { complete:false, reason:"Pasta do módulo ausente." };
      continue;
    }
    const loose = moduleFolder.getFiles();
    if (loose.hasNext()) anomalies.push({ module:moduleName, status:"FILES_OUTSIDE_RECORD_FOLDER", details:"Há arquivos diretamente na pasta do módulo." });
    const records = allFolders(moduleFolder);
    for (const recordFolder of records) {
      const recordName = String(recordFolder.getName() || "");
      if (moduleName !== "CHECKLIST") {
        appendFiles(recordFolder, moduleName, recordName);
        continue;
      }
      const looseItemFiles = recordFolder.getFiles();
      if (looseItemFiles.hasNext()) anomalies.push({ module:moduleName, recordId:recordName, status:"FILES_OUTSIDE_ITEM_FOLDER", details:"Há arquivos diretamente na pasta do checklist." });
      const items = allFolders(recordFolder);
      for (const itemFolder of items) {
        appendFiles(itemFolder, moduleName, recordName + "/" + String(itemFolder.getName() || ""));
      }
    }
    moduleStatus[moduleName] = { complete:true, recordsScanned:records.length };
  }

  const complete = Object.keys(modulos).every(key => moduleStatus[key]?.complete === true);
  return {
    eventId:evento,
    source:"DRIVE_PRODUCAO",
    readOnly:true,
    complete,
    modules:moduleStatus,
    driveFiles,
    anomalies,
    totals:{ foldersVisited, filesVisited }
  };
}
