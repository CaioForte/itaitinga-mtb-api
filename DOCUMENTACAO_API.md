# Documentação da API — Itaitinga MTB Race

> Documento técnico baseado nas rotas e validações do Worker. Atualize esta documentação junto com alterações de endpoints ou contratos.
>
> **API de produção:** https://itaitinga-mtb-api.itaitingamtbrace.workers.dev/

## 1. Visão geral

A API é executada em Cloudflare Workers, utiliza Cloudflare D1 como banco de dados e integra serviços externos para checkout e arquivos.

- **Base URL:** `https://itaitinga-mtb-api.itaitingamtbrace.workers.dev`
- **Formato padrão:** JSON em UTF-8.
- **Métodos:** `GET`, `POST` e `OPTIONS` (preflight CORS).
- **Fuso usado nas regras de datas do evento:** `America/Fortaleza` / UTC−03:00.
- **Identificador do evento:** enviado no campo `evento` ou na query string, conforme a rota.
- **Resposta JSON padrão:** `{ "sucesso": true|false, ... }`.

Rotas que entregam arquivos podem responder com conteúdo binário e cabeçalhos `Content-Type` e `Content-Disposition`, em vez do envelope JSON.

## 2. CORS

O Worker responde a preflight `OPTIONS` e permite chamadas de navegador originadas destes endereços:

- `https://itaitinga-mtb-inscricoes.pages.dev`
- `https://adm.itaitingamtbrace.workers.dev`

Métodos CORS: `GET, POST, OPTIONS`. Cabeçalhos permitidos: `Content-Type, Authorization`.

Se um novo domínio de frontend for utilizado, ele precisa ser incluído na lista de origens permitidas no Worker.

## 3. Convenções de autenticação

### Rotas públicas

Não exigem sessão administrativa. Algumas exigem validação de CPF, código individual de acesso, referência da inscrição ou dados de confirmação de pagamento.

### Rotas administrativas

A maioria recebe o token de sessão no JSON:

```json
{
  "token": "TOKEN_RETORNADO_NO_LOGIN",
  "evento": "CODIGO_DO_EVENTO"
}
```

O campo `evento` é obrigatório nas operações vinculadas a um evento. A API verifica se o administrador possui acesso àquele evento. Administradores principais têm acesso aos eventos ativos.

**Exceção para download de documento de inscrição:** `GET /admin/registration-file` recebe o token no cabeçalho `Authorization: Bearer TOKEN`, além de `fileId` e `evento` na query string.

Não armazene tokens em código público, URLs, logs ou repositórios. A sessão administrativa expira após **6 horas**. O logout invalida o token no servidor.

## 4. Formato de resposta e erros

Exemplo de sucesso:

```json
{
  "sucesso": true,
  "dados": {
    "id": "IDENTIFICADOR"
  }
}
```

Exemplo de erro:

```json
{
  "sucesso": false,
  "mensagem": "Descrição do problema."
}
```

Códigos HTTP utilizados:

| Código | Significado |
|---|---|
| 200 | Requisição processada |
| 204 | Preflight CORS sem conteúdo |
| 400 | Campo ausente, inválido ou requisição malformada |
| 401 | Sessão inválida/expirada ou credencial inválida |
| 403 | Operação não permitida, evento indisponível ou limite de acesso |
| 404 | Rota, evento, inscrição ou arquivo não encontrado |
| 409 | Conflito com o estado atual do registro |
| 429 | Limite de requisições/tentativas excedido |
| 500 | Erro interno |
| 502 | Falha em integração externa |
| 503 | Serviço ou integração indisponível |

Erros não previstos são registrados no log do Worker e retornam `500` com a mensagem genérica `Erro interno na API.`.

## 5. Endpoints públicos

### 5.1 Verificar saúde da API

`GET /health`

Não exige autenticação.

Exemplo:

```bash
curl https://itaitinga-mtb-api.itaitingamtbrace.workers.dev/health
```

Resposta:

```json
{
  "sucesso": true,
  "mensagem": "API conectada ao Cloudflare D1",
  "banco": "conectado",
  "eventos_cadastrados": 3
}
```

O total é dinâmico e pode mudar.

### 5.2 Consultar evento

`GET /public/event?evento=CODIGO_DO_EVENTO`

Retorna os dados públicos de um evento ativo.

Parâmetros:
- `evento` — obrigatório; código do evento.

Resposta contém `dados.evento`, com identificador, nome, abertura e encerramento das inscrições, data do evento, link do mapa e convite do grupo de WhatsApp (quando cadastrados).

Erros comuns: `400` para código ausente/inválido; `404` para evento inexistente ou inativo.

### 5.3 Listar percursos públicos

`GET /public/routes?evento=CODIGO_DO_EVENTO`

Retorna os percursos ativos do evento, ordenados pela configuração do organizador.

Cada item de `dados.percursos` pode conter:
- `id`, `nome`
- `distanciaKm`, `altimetriaM`
- `descricao`, `mapaUrl`, `imagemUrl`
- `nomeArquivoGpx`, `categorias`, `possuiGpx`

### 5.4 Listar categorias e preços

`GET /public/categories?evento=CODIGO_DO_EVENTO`

Retorna categorias ativas, percurso vinculado, regras etárias, documentos exigidos e preço calculado com o lote vigente.

Campos relevantes de cada categoria:
- `id`, `name`, `routeId`, `routeName`, `routeDistanceKm`
- `type`, `isTeam`, `participationType`, `composition`
- `isLocal`, `minAge`, `maxAge`
- `requiredDocuments`, `price`, `description`

A resposta também inclui `eventDate`. O preço é retornado em unidade monetária (não em centavos); pode ser `null` quando não há preço aplicável.

### 5.5 Verificar se CPF já está inscrito

`POST /public/registration-check`

JSON:

```json
{
  "evento": "CODIGO_DO_EVENTO",
  "cpf": "00000000000"
}
```

Também aceita `cpfs`, um array com um ou dois CPFs, para validação de dupla.

Resposta contém `dados.jaCadastrado` e `dados.resultados`, com o CPF normalizado e `jaCadastrado` individual. A API valida dígitos verificadores e exige CPFs diferentes em inscrições de dupla.

### 5.6 Criar inscrição pública e iniciar checkout

`POST /public/registrations`

Cria a inscrição e inicia o fluxo de pagamento.

Campos principais:
- `evento` — código do evento ativo.
- `categoria` — nome da categoria ativa.
- `privacyPolicyAccepted` — deve ser `true`.
- `privacyPolicyVersion` — versão vigente da política; atualmente `2026-12-17-v1`.
- Para categoria individual: dados do atleta no corpo principal.
- Para categoria de dupla: `atletas` deve conter exatamente dois objetos de atleta.

Campos de atleta reconhecidos no cadastro: `nome`, `cpf`, `email`, `telefone`, `dataNascimento`, `sexo`, `estado`, `cidade`, `pcd`, `equipe` e `documentos`.

Exemplo ilustrativo de inscrição individual:

```json
{
  "evento": "CODIGO_DO_EVENTO",
  "categoria": "NOME_DA_CATEGORIA",
  "privacyPolicyAccepted": true,
  "privacyPolicyVersion": "2026-12-17-v1",
  "nome": "Nome do atleta",
  "cpf": "00000000000",
  "email": "atleta@example.com",
  "telefone": "85999999999",
  "dataNascimento": "1990-01-15",
  "sexo": "MASCULINO",
  "estado": "CE",
  "cidade": "Itaitinga",
  "pcd": "NAO",
  "equipe": "",
  "documentos": []
}
```

Para dupla, envie os dados dos dois participantes em `atletas: [{...}, {...}]`, em vez dos campos de atleta no nível principal. Os campos obrigatórios e documentos são validados de acordo com a categoria.

A rota pública não aceita cortesia nem observações administrativas. O período de inscrição precisa estar aberto. O cadastro público é limitado por proteção contra abuso.

A resposta de sucesso contém os dados da inscrição e as informações do checkout gerado. Consulte o objeto retornado para obter a referência e o link de pagamento; não monte esses valores manualmente.

### 5.7 Consultar inscrição por CPF

`POST /public/registration-lookup`

JSON mínimo:

```json
{
  "evento": "CODIGO_DO_EVENTO",
  "cpf": "00000000000"
}
```

Para liberar dados protegidos e ações da inscrição, informe também `codigoAcesso`, quando solicitado:

```json
{
  "evento": "CODIGO_DO_EVENTO",
  "cpf": "00000000000",
  "codigoAcesso": "CODIGO_INDIVIDUAL"
}
```

Sem o código individual, a API retorna apenas informações básicas, como categoria, percurso, situação resumida do pagamento, número de inscrição/placa e, quando aplicável, o checkout do próprio atleta. Dados cadastrais protegidos e ações adicionais exigem o código de acesso.

### 5.8 Escolher forma de pagamento de uma dupla

`POST /public/registration-payment-option`

Disponível para o Atleta 1, com código individual válido.

```json
{
  "evento": "CODIGO_DO_EVENTO",
  "cpf": "00000000000",
  "codigoAcesso": "CODIGO_INDIVIDUAL",
  "opcao": "INTEGRAL"
}
```

`opcao` aceita:
- `INTEGRAL` — Atleta 1 paga o valor total da dupla.
- `PARTE` — valor dividido entre os dois atletas.

A seleção não pode ser alterada depois que um pagamento for confirmado. A resposta inclui `checkoutUrl`, `orderNsu`, valores e opção selecionada.

### 5.9 Completar cadastro do Atleta 2

`POST /public/registration-complete`

Completa os dados individuais do segundo atleta de uma dupla. Exige evento, CPF do Atleta 2, código de acesso e aceite da política de privacidade.

Estrutura:

```json
{
  "evento": "CODIGO_DO_EVENTO",
  "cpf": "00000000000",
  "codigoAcesso": "CODIGO_INDIVIDUAL",
  "privacyPolicyAccepted": true,
  "privacyPolicyVersion": "2026-12-17-v1",
  "atleta": {
    "nome": "Nome do atleta",
    "email": "atleta@example.com",
    "telefone": "85999999999",
    "dataNascimento": "1990-01-15",
    "sexo": "MASCULINO",
    "estado": "CE",
    "cidade": "Itaitinga",
    "pcd": "NAO",
    "equipe": ""
  }
}
```

A rota só completa o cadastro do Atleta 2. Se o cadastro já estiver completo, retorna essa condição sem duplicar os dados.

### 5.10 Consultar status por referência

`POST /public/registration-status`

```json
{
  "evento": "CODIGO_DO_EVENTO",
  "ref": "REG-UUID_DA_INSCRICAO"
}
```

Retorna categoria, percurso, status de pagamento e status da inscrição. Para dupla, também apresenta o resumo consolidado e os status individuais.

### 5.11 Retorno/validação de pagamento

`POST /public/registration-payment-return`

Recebe os dados do retorno do checkout e confirma o pagamento consultando a InfinitePay no servidor.

Campos esperados:
- `evento`
- `ref`
- `order_nsu`
- `transaction_nsu`
- `invoice_slug` (ou `slug`)
- `receipt_url` (opcional)
- `capture_method` (quando fornecido)

A API não confia apenas no retorno do navegador: consulta a InfinitePay, valida confirmação e valor e só então atualiza o pagamento. Não use esta rota para simular confirmação.

### 5.12 Assistente público

`POST /public/assistant`

```json
{
  "evento": "CODIGO_DO_EVENTO",
  "mensagem": "Quais são os documentos necessários?"
}
```

Retorna `resposta` em texto. A mensagem é limitada a 1.600 caracteres. Dados pessoais, como CPF, e-mail e telefone, não devem ser enviados ao assistente; a API direciona consultas individuais para o fluxo seguro de consulta de inscrição.

### 5.13 Download de GPX público

`GET /public/routes/{routeId}/gpx?evento=CODIGO_DO_EVENTO`

Retorna o arquivo GPX do percurso ativo, quando disponível. A resposta é binária e inclui nome de arquivo para download. O identificador do percurso deve ser o ID retornado por `/public/routes`.

## 6. Endpoints administrativos

As rotas abaixo são destinadas ao painel administrativo. Salvo quando indicado, envie `token` e `evento` no JSON. A autorização também verifica o vínculo do administrador com o evento.

| Método e rota | Finalidade |
|---|---|
| `POST /admin/login` | Autenticar administrador; recebe `email` e `senha`. |
| `POST /admin/logout` | Encerrar sessão; recebe `token`. |
| `POST /admin/me` | Validar sessão e retornar administrador/eventos permitidos; recebe `token`. |
| `POST /admin/users` | Gerenciar usuários administrativos; somente administrador principal. |
| `POST /admin/events` | Listar, criar, alterar e ativar/desativar eventos; somente administrador principal para operações de gestão. |
| `POST /admin/dashboard` | Obter indicadores e resumo do evento. |
| `POST /admin/registrations` | Listar inscrições ou cadastrar manualmente; a ação `cadastrarInscricao` aciona o cadastro administrativo. |
| `POST /admin/registration-detail` | Consultar detalhes de uma inscrição. |
| `POST /admin/registration-edit` | Editar dados de inscrição, conforme validações da operação. |
| `POST /admin/registration-confirm` | Confirmar inscrição paga administrativamente. |
| `POST /admin/registration-payment` | Alterar informações/status de pagamento. |
| `POST /admin/registration-checkout` | Gerar checkout para inscrição. |
| `POST /admin/registration-category-change` | Trocar categoria de inscrição paga, conforme regras e prazos. |
| `POST /admin/registration-discount` | Conceder desconto em inscrição. |
| `POST /admin/catalog` | Gerenciar percursos, categorias, lotes e tabelas de preço. |
| `POST /admin/checklists` | Criar, editar, listar e arquivar checklists do evento. |
| `POST /admin/kit-pickups` | Listar atletas elegíveis e registrar retirada individual de kit com foto. |
| `POST /admin/kit-pickup-photo` | Consultar a foto vinculada à retirada de um atleta. |
| `POST /checklist/api` | Executar checklist: carregar itens, alterar status, registrar observação e consultar histórico. |
| `POST /checklist/file` | Obter anexo de checklist; recebe `token` e `attachment_id`. |
| `POST /admin/attachments/reconcile` | Reconciliar anexos entre os registros e o armazenamento integrado. |
| `POST /admin/routes/gpx` | Enviar, substituir ou remover GPX de um percurso. |
| `POST /admin/registration-file` | Enviar ou listar documentos vinculados a uma inscrição. |
| `GET /admin/registration-file` | Obter documento; usa Bearer token e query `fileId` + `evento`. |
| `POST /admin/sponsorships` | Listar, criar, editar e excluir recebimentos de patrocínio. |
| `POST /admin/sponsorship-file` | Obter comprovante/anexo de patrocínio. |
| `POST /admin/expenses` | Listar e gerenciar despesas, pagamentos e anexos. |
| `POST /admin/expense-file` | Obter anexo de despesa. |

### 6.1 Login administrativo

`POST /admin/login`

```json
{
  "email": "admin@example.com",
  "senha": "SENHA"
}
```

Resposta de sucesso contém:
- `dados.token`
- `dados.administrador.id`, `nome`, `email`, `isSuperadmin`
- `dados.administrador.eventos`
- `dados.expiracaoSegundos` (21.600 segundos)

Após oito falhas de login dentro da janela de proteção, o IP fica temporariamente bloqueado por 15 minutos. O Worker precisa receber o cabeçalho de IP da Cloudflare para aplicar essa proteção.

### 6.2 Gerenciar usuários

`POST /admin/users`

Exige token de administrador principal. Ações documentadas no código:
- `listar` (padrão)
- `criar` — recebe `nome`, `email`, `senha`, `eventos`.
- `alterarSenha` — recebe `id`, `eventos` e, opcionalmente, `senha`.
- `status` — ativar/desativar usuário.

A senha inicial deve ter pelo menos seis caracteres. Um usuário comum precisa estar vinculado a pelo menos um evento ativo.

### 6.3 Gerenciar eventos

`POST /admin/events`

Ações:
- `listar`
- `criar`
- `alterar`
- `status`

Na criação/alteração, os campos incluem `codigo` (ou `id`), `nome`, `tipo` (`MTB` ou `TRAIL`), `inicioInscricoes`, `fimInscricoes`, `dataEvento`, `mapsUrl`, `whatsappGroupUrl` e `numeroInicialPlaca`. Datas de abertura/encerramento usam `YYYY-MM-DDTHH:mm`. O código do evento não pode ser alterado após a criação.

### 6.4 Gerenciar catálogo

`POST /admin/catalog`

O campo `action` seleciona a operação. Entre as ações existentes estão:
- Percursos: `adminPercursos`, `listarPercursos`, `criarPercurso`, `editarPercurso`, `alterarStatusPercurso`.
- Categorias, lotes e preços: operações do catálogo são processadas pelo mesmo endpoint e validadas de acordo com o tipo de ação.

Exemplo de criação de percurso:

```json
{
  "token": "TOKEN",
  "evento": "CODIGO_DO_EVENTO",
  "action": "criarPercurso",
  "nome": "Percurso Sport",
  "distanciaKm": 30,
  "altimetriaM": 450,
  "descricao": "Descrição do percurso",
  "mapaUrl": "https://example.com/mapa",
  "imagemUrl": "https://example.com/imagem",
  "ordem": 1
}
```

### 6.5 Checklists

`POST /admin/checklists` — ações `listar`, `criar`, `alterar` e ações de arquivamento/gestão definidas no Worker. Para criar/alterar, os campos principais são `title`, `description` e `items`. Cada item possui `description` e pode possuir `checklist_item_id` e `active`.

`POST /checklist/api` — recebe `checklist_id` e `action`:
- `carregar` — carregar checklist, itens e contadores.
- `status` — recebe `checklist_item_id`, `status` (`pending`, `in_progress`, `resolved`) e, para reabrir item resolvido, `justification`.
- `observar` — recebe `checklist_item_id` e `observation`.
- `historico` — recebe `checklist_item_id`.

### 6.6 Documentos de inscrição

`POST /admin/registration-file`

Recebe `token`, `evento`, `id` (ou `registrationNumber`) e `action`:
- `listar` — lista documentos associados.
- `upload` (padrão) — recebe `fileName`, `mimeType`, `fileBase64` e, opcionalmente, `tipoDocumento`.

Formatos aceitos: PDF, JPEG, PNG e WEBP. Tamanho máximo: 5 MB.

Para baixar:

`GET /admin/registration-file?evento=CODIGO_DO_EVENTO&fileId=ID_DO_ARQUIVO`

Cabeçalho: `Authorization: Bearer TOKEN`. O arquivo é transmitido como binário e não deve ser tratado como JSON.

### 6.7 Arquivos GPX

`POST /admin/routes/gpx`

Recebe `token`, `evento`, `routeId`, `action` e, para upload/substituição, `fileName` e `fileBase64`.

Ações: `upload`, `replace`, `remove` ou `remover`. O arquivo deve ter extensão `.gpx`, XML/GPX válido em UTF-8 e no máximo 5 MB.

### 6.8 Despesas e patrocínios

`POST /admin/expenses` usa o campo `action` para operações como `criarDespesa`, `editarDespesa`, `excluirDespesa`, `registrarPagamento`, `vincularAnexoPagamento`, `uploadAnexoDespesa` e `listarAnexosDespesa`. Sem ação específica, retorna a listagem de despesas.

`POST /admin/sponsorships` usa `action`:
- `criarPatrocinio` e `editarPatrocinio` — recebem `patrocinador`, `valor`, `dataRecebimento`, `formaPagamento`, `observacoes` e dados de comprovante quando aplicável.
- `excluirPatrocinio` — recebe `id`.
- Sem ação específica, retorna os recebimentos e o total recebido.

Os valores monetários dessas operações são enviados em unidade monetária (por exemplo, reais), não em centavos.

## 7. Integrações e webhooks

### 7.1 Webhook InfinitePay

`POST /webhooks/infinitepay`

Endpoint de integração para notificações da InfinitePay. Não deve ser chamado pelo navegador do atleta. O processamento valida os dados recebidos e atualiza o estado do pagamento conforme as regras do Worker.

### 7.2 Armazenamento de arquivos

Os fluxos de documentos, comprovantes, GPX e anexos usam as integrações configuradas no ambiente do Worker, incluindo Google Apps Script/Drive. Não exponha segredos de integração no frontend.

## 8. Limites e proteção contra abuso

As rotas públicas sensíveis possuem limitação de requisições. Os parâmetros são aplicados no Worker por rota; os limites podem ser ajustados no código.

| Rota | Limite configurado |
|---|---|
| `POST /public/assistant` | 12 requisições por minuto; bloqueio de 5 minutos |
| `POST /public/registration-check` | 8 requisições por minuto; bloqueio de 5 minutos |
| `POST /public/registration-payment-option` | 8 requisições por 5 minutos; bloqueio de 10 minutos |
| `POST /public/registration-complete` | 8 requisições por 10 minutos; bloqueio de 10 minutos |
| `POST /public/registration-status` | 20 requisições por 5 minutos; bloqueio de 5 minutos |
| `POST /public/registrations` | 5 requisições por 10 minutos; bloqueio de 15 minutos |
| `POST /public/registration-payment-return` | 20 requisições por 5 minutos; bloqueio de 5 minutos |
| `POST /admin/login` | Bloqueio após 8 falhas na janela de 15 minutos; bloqueio por 15 minutos |

A consulta pública por CPF (`/public/registration-lookup`) utiliza um limitador específico. O limite é definido pela função `verificarLimiteConsultaCpf` no Worker.


## 8.1 Limites de vagas por evento e categoria

O cadastro administrativo de eventos aceita dois controles independentes:

- `limiteInscricoes`: limite total de atletas do evento.
- `limitesCategorias`: objeto com o limite de atletas de cada categoria, indexado pelo ID da categoria.

Envie `null` ou texto vazio para deixar um limite sem restrição. Os limites configurados devem ser inteiros positivos. O limite geral continua valendo mesmo quando uma categoria não possui limite próprio.

Exemplo de criação/edição pelo endpoint administrativo:

```json
{
  "action": "alterar",
  "token": "TOKEN",
  "id": "MTB2027",
  "codigo": "MTB2027",
  "nome": "Itaitinga MTB Race 2027",
  "tipo": "MTB",
  "inicioInscricoes": "2027-01-01T08:00",
  "fimInscricoes": "2027-02-01T18:00",
  "dataEvento": "2027-03-15",
  "numeroInicialPlaca": 1,
  "limiteInscricoes": 300,
  "limitesCategorias": {
    "CAT-ID-SPORT": 120,
    "CAT-ID-PRO": 80
  }
}
```

Na listagem `POST /admin/events` com `action: "listar"`, cada evento retorna `max_registrations` e `category_limits`, contendo o ID, nome e limite de cada categoria ativa.

A resposta de `GET /public/categories?evento=...` informa a ocupação geral do evento (`registrationLimit`, `registeredCount`, `availableSlots`, `full`) e, em cada categoria, os mesmos campos de disponibilidade. `registeredCount` representa vagas ocupadas (atletas), não quantidade de inscrições/duplas; uma dupla parcialmente paga conta como duas vagas.

O Worker prepara o schema automaticamente e de forma idempotente: adiciona as colunas de limite, cria os índices de ocupação e instala os triggers de proteção no D1 antes de listar/alterar eventos, consultar categorias públicas ou inserir inscrições. Não é necessário executar uma migration manual para ativar esse recurso.

**Regras de ocupação:**
- A contagem considera inscrições individuais pagas e duplas com pelo menos um integrante pago; registros cancelados não geram ocupação. Para uma dupla, os dois registros são tratados como uma única unidade de capacidade, equivalente a duas vagas.
- Inscrições de cortesia também ocupam vaga: embora não gerem cobrança financeira, são registradas com `payment_status = 'PAGO'` e entram na mesma contagem. Isso não significa que gerem valor arrecadado.
- Inscrição individual com pagamento confirmado ocupa uma vaga. Na dupla, basta um dos dois atletas estar com `payment_status = 'PAGO'` para reservar as duas vagas da dupla, tanto no limite geral quanto no limite da categoria; quando ambos pagam, a ocupação continua sendo de duas vagas, sem duplicidade. Se nenhum integrante estiver pago, a dupla não ocupa vagas. Quando os dois registros da dupla são cancelados, as duas vagas são liberadas.
- Uma inscrição individual pendente não reserva vaga. Na dupla, se nenhum atleta pagou, a dupla não reserva vagas; se ao menos um pagou, as duas vagas ficam reservadas, mesmo que o pagamento do parceiro continue pendente. A dupla só libera as duas vagas quando os dois registros estiverem cancelados.
- A consulta pública de categorias apresenta a ocupação e a disponibilidade com base exclusivamente nos pagamentos confirmados.
- No momento de cada novo cadastro, o D1 valida novamente a capacidade disponível, considerando a ocupação já paga e a quantidade de vagas exigida pela nova inscrição (uma vaga individual ou duas vagas para dupla). Essa validação ocorre no banco e não depende da disponibilidade exibida por uma página que possa estar desatualizada.
- A confirmação de um pagamento já recebido pela operadora não é bloqueada por limite, para evitar que o sistema deixe de registrar um valor efetivamente pago. Assim, uma inscrição pendente criada anteriormente ainda pode ser paga mesmo que a capacidade tenha sido alcançada depois.
- Como pendentes não reservam vagas, mais de uma inscrição pendente pode ser criada enquanto a ocupação paga ainda permitir; pagamentos simultâneos ou posteriores podem ultrapassar o limite antes que todos sejam confirmados. O limite funciona como controle de disponibilidade no cadastro, mas não como reserva temporária de checkout.
- O campo de limite por categoria fica disponível ao editar o evento depois que as categorias forem cadastradas.

## 9. Exemplos rápidos com cURL

Consultar categorias:

```bash
curl "https://itaitinga-mtb-api.itaitingamtbrace.workers.dev/public/categories?evento=CODIGO_DO_EVENTO"
```

Verificar CPF:

```bash
curl -X POST "https://itaitinga-mtb-api.itaitingamtbrace.workers.dev/public/registration-check" \
  -H "Content-Type: application/json" \
  -d '{"evento":"CODIGO_DO_EVENTO","cpf":"00000000000"}'
```

Login administrativo:

```bash
curl -X POST "https://itaitinga-mtb-api.itaitingamtbrace.workers.dev/admin/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","senha":"SENHA"}'
```

Consultar dashboard (substitua o token e o evento):

```bash
curl -X POST "https://itaitinga-mtb-api.itaitingamtbrace.workers.dev/admin/dashboard" \
  -H "Content-Type: application/json" \
  -d '{"token":"TOKEN","evento":"CODIGO_DO_EVENTO"}'
```

## 10. Configuração operacional

O Worker utiliza, no mínimo, o binding D1 `DB`. Recursos adicionais dependem dos fluxos utilizados, como integrações de Google Apps Script/Drive, credenciais de upload e configuração da InfinitePay.

Nomes de variáveis e segredos devem ser configurados no ambiente do Cloudflare. Nunca inclua valores secretos nesta documentação ou no repositório.

## 11. Manutenção desta documentação

Ao criar, remover ou alterar uma rota:
1. Atualize a tabela de endpoints e os exemplos de payload.
2. Atualize autenticação, permissões e códigos de erro.
3. Revise limites de requisição quando forem alterados.
4. Execute os testes automatizados e valide os fluxos no ambiente de teste antes da publicação.
5. Confirme se os frontends continuam usando os mesmos contratos.

---
Documento mantido no repositório `CaioForte/itaitinga-mtb-api`.


## 12. Retirada de kits

O módulo administrativo de retirada de kits utiliza os endpoints abaixo. A listagem retorna somente atletas com pagamento confirmado (payment_status = PAGO) ou cortesia (is_courtesy = 1), excluindo inscrições canceladas. Em duplas, cada atleta é listado e controlado individualmente.

### Listar atletas elegíveis e situação da retirada

POST /admin/kit-pickups

Payload:

```json
{
  "token": "TOKEN_ADMIN",
  "evento": "CODIGO_DO_EVENTO",
  "action": "listar"
}
```

A resposta contém atletas e o resumo total, retirados e pendentes. Cada atleta inclui identificador da inscrição, número, placa, nome, CPF, categoria, pagamento, indicação de cortesia e dados da retirada, quando existente.

### Registrar retirada com foto obrigatória

POST /admin/kit-pickups

Payload:

```json
{
  "token": "TOKEN_ADMIN",
  "evento": "CODIGO_DO_EVENTO",
  "action": "registrar",
  "registration_id": "ID_DA_INSCRICAO",
  "mime_type": "image/jpeg",
  "file_base64": "BASE64_DA_FOTO"
}
```

Regras:
- A foto deve ser JPG, PNG ou WEBP, com até 5 MB.
- O Worker valida a sessão, o acesso ao evento, a elegibilidade do atleta e a assinatura real do arquivo.
- O arquivo é armazenado de forma privada no Google Drive, seguindo a estrutura `EVENTO/Chekin/ChekinNNN`. O número individual da inscrição identifica a pasta; em duplas, os sufixos `-1` e `-2` mantêm uma pasta independente para cada atleta (por exemplo, `Chekin001-1` e `Chekin001-2`).
- O D1 registra o vínculo com o arquivo, o usuário administrativo responsável e a data/hora da entrega.
- Uma retirada já registrada não pode ser duplicada. O banco possui chave única por inscrição.
- A operação deve ser feita separadamente para cada atleta de uma dupla.

### Consultar a foto e o comprovante da retirada

POST /admin/kit-pickup-photo

Payload:

```json
{
  "token": "TOKEN_ADMIN",
  "evento": "CODIGO_DO_EVENTO",
  "registration_id": "ID_DA_INSCRICAO"
}
```

A foto é retornada em Base64 após validação de sessão, acesso ao evento e vínculo do arquivo com a inscrição.

### Integração Google Apps Script

O Worker chama internamente as ações uploadKitPickupPhotoWorker e getKitPickupPhotoWorker, autenticadas pelo segredo de integração já utilizado pelo sistema de anexos. O Apps Script precisa estar atualizado com essas ações para que o upload e a consulta das fotos funcionem.
