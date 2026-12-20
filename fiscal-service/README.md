# Horus.FiscalService — microserviço fiscal privado (NFC-e via Zeus)

Emissão de NFC-e **direto na SEFAZ** usando a biblioteca open source
[Zeus.Net.NFe.NFCe](https://github.com/ZeusAutomacao/DFe.NET), extraído do
executável `ZeusFiscal` do projeto Hórus PDV (MIT) e expandido para HTTP.
Substitui a estação Windows com ACBr Monitor: roda em container Linux
qualquer (VM pequena, VPS, PaaS que rode .NET 8), privado atrás de token.

## Endpoints

Todos exigem o header `X-Fiscal-Token: <FISCAL_SERVICE_TOKEN>` (exceto `/health`).

| Rota | Descrição |
|---|---|
| `GET /health` | `{status, service, allowsProduction}` |
| `POST /v1/fiscal/inspect` | Valida certificado (validade + CNPJ do titular) |
| `POST /v1/fiscal/status` | Status do webservice SEFAZ da UF |
| `POST /v1/fiscal/emit` | Monta, assina e transmite a NFC-e (síncrono) |
| `POST /v1/fiscal/cancel` | Evento de cancelamento (prazo SEFAZ se aplica) |
| `POST /v1/fiscal/query` | Consulta protocolo pela chave |

### `POST /v1/fiscal/emit`

Entrada (espelha `SaleData`/`CompanyData`/`FiscalConfig` do PDV Master):

```json
{
  "sale": { "id": "...", "date": "2026-12-20T10:00:00-03:00", "subtotal": 10, "discount": 0, "total": 10,
            "paymentMethod": "PIX", "customer": { "document": "12345678909", "name": "Fulano" },
            "items": [{ "product": { "code": "P1", "barcode": null, "name": "Produto", "ncm": "09012100",
                                     "cest": null, "origin": "0", "taxGroup": "C", "unit": "UN" },
                         "quantity": 1, "unitPrice": 10, "discount": 0, "total": 10 }] },
  "company": { "corporateName": "...", "fantasyName": "...", "cnpj": "12345678000123", "ie": "123456789",
               "im": null, "taxRegime": "1", "address": "Rua A, 100", "phone": null, "postalCode": "90000000",
               "city": "Porto Alegre", "state": "RS", "municipalityCode": "4314902" },
  "config": { "environment": "2", "nfceSeries": 1, "cscId": "000001", "cscToken": "..." },
  "credential": { "pfxBase64": "...", "password": "...", "cnpj": "12345678000123", "uf": "RS" },
  "numeroNFe": null
}
```

Respostas:
- Autorizada: `200 {authorized:true, accessKey, protocol, cStat:100, numero, serie, qrCode, urlConsulta, xmlProcBase64}`
- Rejeitada pela SEFAZ: `200 {authorized:false, cStat, xMotivo, accessKey, numero, serie}`
- Erro de validação/config: `400 {error, message}` · produção desligada: `403` · SEFAZ/rede: `502 {error:"unavailable"}`

`credential` é opcional: sem ele, o serviço usa o certificado do ambiente
(`FISCAL_A1_PATH` + `FISCAL_A1_PASSWORD`) — modo de **uma instância por
emitente**. Com ele, uma instância atende vários CNPJs (o PDV Master guarda
o PFX por loja; ver limitações).

## Variáveis de ambiente

| Var | Obrigatória | Descrição |
|---|---|---|
| `FISCAL_SERVICE_TOKEN` | sim | Token exigido no header `X-Fiscal-Token` (sem ele, tudo retorna 500) |
| `ALLOW_PRODUCTION` | não | `true` libera `environment:"1"` (padrão: bloqueado) |
| `FISCAL_A1_PATH` / `FISCAL_A1_PASSWORD` | não | Certificado padrão da instância |
| `FISCAL_DATA_DIR` | não | Onde fica `numbering.json` (padrão `./data`) |
| `PORT` | não | Porta HTTP (padrão 8080) |

## Rodar

```bash
# local
FISCAL_SERVICE_TOKEN=dev-token dotnet run

# container
docker build -t pdv-fiscal .
docker run -d --name pdv-fiscal -p 8080:8080 \
  -e FISCAL_SERVICE_TOKEN=<segredo> \
  -e FISCAL_A1_PATH=/run/secrets/loja.pfx -e FISCAL_A1_PASSWORD=<senha> \
  -v fiscal-data:/app/data -v /host/certs:/run/secrets:ro \
  pdv-fiscal
```

Segurança: exponha **somente** para a rede do chamador (o Worker do PDV
Master via URL HTTPS privada/VPN/Tunnel). Nunca logue PFX/senhas; o serviço
não persiste certificado quando ele vem por requisição.

## Limitações atuais (v1)

- **Apenas Simples Nacional** (CRT 1/2): ICMS via CSOSN (A→103, demais→102),
  PIS/COFINS CST 49 zerados — mesmo recorte já documentado no PDV Master.
  Regime Normal exige alíquotas de ICMS/PIS/COFINS por item (próxima etapa).
- **Sem contingência offline** (`tpEmis=1`): SEFAZ fora do ar → erro 502 e o
  PDV Master mantém a venda como `OFFLINE` para reenvio manual (nunca
  reenvia sozinho).
- **Sem inutilização** de numeração queimada (falha de transporte após
  atribuir o número pode deixar buraco — a SEFAZ aceita buracos justificados
  em contingência futura; inutilização é endpoint futuro).
- Numeração (`nNF`) sequencial **por instância**, persistida em
  `FISCAL_DATA_DIR/numbering.json`. Ao trocar de emissor, continue a partir
  do último número usado (`numeroNFe` no payload ou a contagem do arquivo).
- Cartão: `card` (bandeira/autorização) não é preenchido — homologar com
  `tpIntegra`/autorização se a loja operar com TEF/POS físico.

## Homologação (checklist)

1. Subir o serviço (homologação é o padrão; `ALLOW_PRODUCTION` desligado).
2. Certificado A1 de **homologação** da loja + CSC de homologação (portal
   SEFAZ do estado; CSC de produção é outro).
3. `POST /v1/fiscal/inspect` → certificado válido e CNPJ confere.
4. `POST /v1/fiscal/status` → `online: true` na UF.
5. Emitir venda de teste no PDV Master (provedor `zeus`) → `authorized:true`,
   conferir chave/protocolo/DANFE e QR no portal SEFAZ de homologação.
6. Cancelar a nota de teste e conferir o evento.
7. Só então: `ALLOW_PRODUCTION=true` + CSC/certificado de **produção**,
   com responsável fiscal acompanhando a primeira emissão real.

## Integração com o PDV Master

No Worker (`workers/`), com `FISCAL_PROVIDER=zeus`, `ZEUS_SERVICE_URL` e
`ZEUS_SERVICE_TOKEN` configurados, `FiscalService.emitNFCe`/`cancelNFCe`/
`checkStatus` passam a chamar este serviço (default continua `acbr`).
O XML autorizado é gravado no R2 (`fiscal/<tenant>/<chave>.xml`) quando o
binding `ASSETS_BUCKET` está presente.
