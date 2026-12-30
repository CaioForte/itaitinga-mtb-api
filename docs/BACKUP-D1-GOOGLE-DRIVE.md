# Backup completo do Cloudflare D1 no Google Drive

## O que foi implementado

- Exportação oficial do D1 em SQL no formato compatível com D1.
- Envio do arquivo SQL ao Google Apps Script e gravação em uma pasta privada do Google Drive.
- Botão **Gerar backup agora** em Configurações no painel administrativo.
- Handler `scheduled` no Worker para execução por Cron Trigger.
- Retenção: todos os backups dos últimos 30 dias; depois, um por semana até completar 84 dias.
- Limite de segurança atual: 30 MiB por arquivo. Acima disso, o envio é interrompido e o Worker registra erro; nenhum arquivo parcial é aceito.

## Configuração necessária

No Worker `itaitinga-mtb-api`, configure estas variáveis/secrets:

| Nome | Tipo | Valor |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | variável | Account ID da conta Cloudflare |
| `D1_DATABASE_ID` | variável | UUID do banco `itaitinga-mtb-prod` |
| `CLOUDFLARE_API_TOKEN` | secret | Token com permissão Account / D1 / Edit |
| `GAS_WEBAPP_URL` | variável | URL do Web App GAS já usada pelo Worker |
| `GAS_UPLOAD_SECRET` | secret | Segredo já usado na integração de uploads |

No projeto Apps Script, a propriedade de script `CLOUDFLARE_UPLOAD_SECRET` deve ter exatamente o mesmo valor de `GAS_UPLOAD_SECRET`. A propriedade `D1_BACKUP_FOLDER_ID` é criada automaticamente na primeira gravação.

## Publicação

1. Publicar o Worker atualizado.
2. No Apps Script, atualizar `codigo.gs`, salvar e publicar uma nova versão do Web App.
3. Em Workers & Pages → `itaitinga-mtb-api` → Settings → Triggers → Cron Triggers, adicionar:
   - Cron: `0 6 * * *`
   - Equivale a 03:00 em Itaitinga (UTC−3).
4. Abrir o painel administrativo → Configurações → **Gerar backup agora** para o primeiro teste.

## Restauração

Nunca importar diretamente sobre a produção como primeiro teste.

1. Criar um banco D1 separado para restauração.
2. Baixar o arquivo `.sql` do Google Drive.
3. Importar para o banco de teste usando Wrangler, por exemplo:

```bash
npx wrangler d1 execute NOME_DO_BANCO_DE_TESTE --remote --file=./backup.sql
```

4. Conferir tabelas, eventos, inscrições, pagamentos e demais dados.
5. Somente depois de validar, planejar a troca do binding `DB` para o banco recuperado.

## Observações importantes

- A exportação oficial D1 pode deixar o banco temporariamente indisponível enquanto o dump é produzido. O processo faz polling contínuo para não cancelar a exportação.
- O backup SQL cobre a estrutura e os dados do D1. Não copia documentos, comprovantes nem fotos armazenados no Google Drive; esses arquivos precisam de uma política de backup separada.
- O Worker registra sucesso/falha nos logs. O primeiro backup real ainda precisa ser executado após a configuração e publicação.
