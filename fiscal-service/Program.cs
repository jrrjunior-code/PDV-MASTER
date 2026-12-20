/**
 * Horus.FiscalService — Microservico fiscal privado (NFC-e via Zeus.Net direto na SEFAZ).
 *
 * Extraido do executavel ZeusFiscal do Horus PDV (MIT) e expandido:
 * - API HTTP privada (token) em vez de stdin/stdout;
 * - monta a NFC-e a partir do JSON da venda, assina e transmite (nao exige XML pre-assinado);
 * - ambiente homologacao/producao parametrizavel (producao exige ALLOW_PRODUCTION=true);
 * - certificado por requisicao (multi-CNPJ) ou arquivo configurado no servico;
 * - numeracao sequencial propria persistida (a SEFAZ exige nNF; o ACBr preenchia isso);
 * - cancelamento e consulta de protocolo.
 *
 * Contrato e limites: ver README.md desta pasta.
 */
using System.Formats.Asn1;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using DFe.Classes.Entidades;
using DFe.Classes.Flags;
using NFe.Classes;
using NFe.Classes.Informacoes;
using NFe.Classes.Informacoes.Detalhe;
using NFe.Classes.Informacoes.Detalhe.Tributacao;
using NFe.Classes.Informacoes.Detalhe.Tributacao.Estadual;
using NFe.Classes.Informacoes.Detalhe.Tributacao.Estadual.Tipos;
using NFe.Classes.Informacoes.Detalhe.Tributacao.Federal;
using NFe.Classes.Informacoes.Detalhe.Tributacao.Federal.Tipos;
using NFe.Classes.Informacoes.Destinatario;
using NFe.Classes.Servicos.Tipos;
using NFe.Classes.Informacoes.Emitente;
using NFe.Classes.Informacoes.Identificacao;
using NFe.Classes.Informacoes.Identificacao.Tipos;
using NFe.Classes.Informacoes.Pagamento;
using NFe.Classes.Informacoes.Total;
using NFe.Servicos;
using NFe.Utils;
using NFe.Utils.InformacoesSuplementares;

var builder = WebApplication.CreateBuilder(args);
var port = Environment.GetEnvironmentVariable("PORT") ?? "8080";
builder.WebHost.UseUrls($"http://*:{port}");
var app = builder.Build();

var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);

// ---------- autenticacao (token estatico, fail-closed) ----------
app.Use(async (ctx, next) =>
{
    if (ctx.Request.Path == "/health") { await next(); return; }
    var expected = Environment.GetEnvironmentVariable("FISCAL_SERVICE_TOKEN");
    if (string.IsNullOrWhiteSpace(expected))
    {
        ctx.Response.StatusCode = 500;
        await ctx.Response.WriteAsJsonAsync(new { error = "server_misconfigured" }, json);
        return;
    }
    var provided = ctx.Request.Headers["X-Fiscal-Token"].ToString();
    if (!TokenEquals(provided, expected))
    {
        ctx.Response.StatusCode = 401;
        await ctx.Response.WriteAsJsonAsync(new { error = "unauthorized" }, json);
        return;
    }
    await next();
});

app.MapGet("/health", () => Results.Json(new
{
    status = "ok",
    service = "pdv-fiscal-zeus",
    allowsProduction = AllowProduction(),
}, json));

app.MapPost("/v1/fiscal/inspect", (InspectReq req) =>
{
    try
    {
        var cnpj = Digits(req.Cnpj);
        if (!Regex.IsMatch(cnpj, @"\A[0-9]{14}\z")) return Bad("invalid_cnpj");
        using var cert = LoadCertificate(req.Credential);
        if (!IsUsable(cert)) return Bad("certificate_invalid_or_expired");
        if (!MatchesCnpj(cert, cnpj)) return Bad("certificate_cnpj_mismatch");
        return Results.Json(new { validFrom = cert.NotBefore.ToUniversalTime(), expiresAt = cert.NotAfter.ToUniversalTime(), cnpj }, json);
    }
    catch (FiscalException ex) { return ErrorResult(ex); }
    catch (Exception ex) when (ex is FormatException or CryptographicException) { return Bad("invalid_certificate"); }
    catch (Exception) { return Unavailable(); }
});

app.MapPost("/v1/fiscal/status", (StatusReq req) =>
{
    try
    {
        var ambiente = ParseAmbiente(req.Environment);
        if (ambiente == TipoAmbiente.Producao && !AllowProduction()) return ForbiddenProduction();
        var uf = ParseUf(req.Uf);
        using var cert = LoadCertificate(req.Credential);
        var cnpj = string.IsNullOrWhiteSpace(req.Cnpj) ? null : Digits(req.Cnpj);
        if (cnpj is not null && !MatchesCnpj(cert, cnpj)) return Bad("certificate_cnpj_mismatch");
        using var svc = CreateService(uf, ModeloDocumento.NFCe, cert, ambiente);
        var ret = svc.NfeStatusServico(false).Retorno;
        return Results.Json(new { online = ret.cStat == 107, code = ret.cStat, xMotivo = ret.xMotivo, tpAmb = ret.tpAmb.ToString() }, json);
    }
    catch (FiscalException ex) { return ErrorResult(ex); }
    catch (Exception) { return Unavailable(); }
});

app.MapPost("/v1/fiscal/emit", (EmitReq req) =>
{
    long numero = 0;
    try
    {
        var ambiente = ParseAmbiente(req.Config.Environment);
        if (ambiente == TipoAmbiente.Producao && !AllowProduction()) return ForbiddenProduction();
        var crt = req.Company.TaxRegime?.Trim();
        if (crt is not ("1" or "2")) return Results.Json(new { error = "unsupported_tax_regime", message = "Este servico atende apenas Simples Nacional (CRT 1 ou 2)." }, json, statusCode: 400);

        var uf = ParseUf(FirstNonEmpty(req.Company.State, req.Credential?.Uf));
        var cnpj = Digits(req.Company.Cnpj);
        if (!Regex.IsMatch(cnpj, @"\A[0-9]{14}\z")) return Bad("invalid_cnpj");
        if (string.IsNullOrWhiteSpace(Digits(req.Company.Ie ?? ""))) return Bad("missing_ie");
        var cMun = Digits(req.Company.MunicipalityCode ?? "");
        if (cMun.Length != 7 || !long.TryParse(cMun, out var cMunFG)) return Bad("missing_or_invalid_cMun");

        using var cert = LoadCertificate(req.Credential);
        if (!IsUsable(cert)) return Bad("certificate_invalid_or_expired");
        if (!MatchesCnpj(cert, cnpj)) return Bad("certificate_cnpj_mismatch");

        var serie = req.Config.NfceSeries;
        numero = req.NumeroNFe is > 0 ? req.NumeroNFe.Value : Numbering.Next(cnpj, serie, ambiente);
        var cNF = string.IsNullOrWhiteSpace(req.Cnf) ? Random.Shared.Next(0, 100_000_000).ToString("D8") : req.Cnf;

        var note = BuildNote(req, uf, cMunFG, ambiente, numero, cNF, crt);
        using var svc = CreateService(uf, ModeloDocumento.NFCe, cert, ambiente);
        var auth = svc.NFeAutorizacao(Random.Shared.Next(1, int.MaxValue), IndicadorSincronizacao.Sincrono, [note]);
        var infProt = auth.Retorno.protNFe?.infProt;
        if (infProt is null || infProt.cStat != 100 || infProt.tpAmb != ambiente || !Regex.IsMatch(infProt.nProt.ToString(), @"\A[0-9]{15}\z"))
        {
            return Results.Json(new
            {
                authorized = false,
                cStat = infProt?.cStat ?? 0,
                xMotivo = infProt?.xMotivo ?? "Sem protocolo de autorizacao.",
                accessKey = infProt?.chNFe,
                numero,
                serie,
            }, json);
        }

        var chave = infProt.chNFe;
        if (string.IsNullOrWhiteSpace(req.Config.CscId) || string.IsNullOrWhiteSpace(req.Config.CscToken))
            throw new FiscalException("missing_csc", "CSC id/token obrigatorios para NFC-e.");
        var qrPayload = BuildQrPayload(chave, ambiente, req.Config.CscId!, req.Config.CscToken!);
        note.infNFeSupl = new infNFeSupl { qrCode = qrPayload };
        try { note.infNFeSupl.urlChave = note.infNFeSupl.ObterUrlConsulta(note, VersaoQrCode.QrCodeVersao2); } catch { /* consulta publica opcional */ }

        var proc = new nfeProc { versao = "4.00", NFe = note, protNFe = auth.Retorno.protNFe };
        var xmlProc = proc.ObterXmlString();
        return Results.Json(new
        {
            authorized = true,
            accessKey = chave,
            protocol = infProt.nProt.ToString(),
            cStat = infProt.cStat,
            numero,
            serie,
            qrCode = qrPayload,
            urlConsulta = note.infNFeSupl.urlChave,
            xmlProcBase64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(xmlProc)),
        }, json);
    }
    catch (FiscalException ex) { return ErrorResult(ex); }
    catch (Exception) { return Unavailable(); }
});

app.MapPost("/v1/fiscal/cancel", (CancelReq req) =>
{
    try
    {
        var key = req.AccessKey ?? "";
        if (!Regex.IsMatch(key, @"\A[0-9]{44}\z")) return Bad("invalid_access_key");
        var justificativa = req.Justificativa?.Trim() ?? "";
        if (justificativa.Length is < 15 or > 255) return Bad("justificativa_must_have_15_to_255_chars");
        var ambiente = ParseAmbiente(req.Environment);
        if (ambiente == TipoAmbiente.Producao && !AllowProduction()) return ForbiddenProduction();
        var uf = ParseUf(key[..2]);
        var cnpj = Digits(req.Cnpj);
        if (cnpj != key.Substring(6, 14)) return Bad("cnpj_does_not_match_access_key");

        using var cert = LoadCertificate(req.Credential);
        if (!IsUsable(cert)) return Bad("certificate_invalid_or_expired");
        if (!MatchesCnpj(cert, cnpj)) return Bad("certificate_cnpj_mismatch");

        using var svc = CreateService(uf, ModeloDocumento.NFCe, cert, ambiente);
        var protocolo = req.Protocol;
        if (string.IsNullOrWhiteSpace(protocolo))
        {
            var consulta = svc.NfeConsultaProtocolo(key).Retorno.protNFe?.infProt;
            if (consulta is null || consulta.cStat is not (100 or 150))
                return Results.Json(new { cancelled = false, cStat = consulta?.cStat ?? 0, xMotivo = consulta?.xMotivo ?? "Protocolo nao encontrado para cancelamento." }, json);
            protocolo = consulta.nProt.ToString();
        }
        var ret = svc.RecepcaoEventoCancelamento(Random.Shared.Next(1, int.MaxValue), 1, protocolo, key, justificativa, cnpj, null);
        var evento = ret.Retorno?.retEvento?.FirstOrDefault();
        var infEvento = evento?.infEvento;
        var cancelled = infEvento?.cStat == 135 || infEvento?.cStat == 136;
        return Results.Json(new { cancelled, cStat = infEvento?.cStat ?? 0, xMotivo = infEvento?.xMotivo ?? ret.Retorno?.xMotivo, nProt = infEvento?.nProt.ToString() }, json);
    }
    catch (FiscalException ex) { return ErrorResult(ex); }
    catch (Exception) { return Unavailable(); }
});

app.MapPost("/v1/fiscal/query", (QueryReq req) =>
{
    try
    {
        var key = req.AccessKey ?? "";
        if (!Regex.IsMatch(key, @"\A[0-9]{44}\z")) return Bad("invalid_access_key");
        var ambiente = ParseAmbiente(req.Environment);
        if (ambiente == TipoAmbiente.Producao && !AllowProduction()) return ForbiddenProduction();
        var uf = ParseUf(key[..2]);
        using var cert = LoadCertificate(req.Credential);
        var cnpj = Digits(req.Cnpj);
        if (!string.IsNullOrWhiteSpace(cnpj) && !MatchesCnpj(cert, cnpj)) return Bad("certificate_cnpj_mismatch");
        using var svc = CreateService(uf, ModeloDocumento.NFCe, cert, ambiente);
        var prot = svc.NfeConsultaProtocolo(key).Retorno.protNFe?.infProt;
        if (prot is null) return Results.Json(new { found = false, cStat = 0 }, json);
        return Results.Json(new { found = true, cStat = prot.cStat, xMotivo = prot.xMotivo, nProt = prot.nProt.ToString(), chNFe = prot.chNFe, tpAmb = prot.tpAmb }, json);
    }
    catch (FiscalException ex) { return ErrorResult(ex); }
    catch (Exception) { return Unavailable(); }
});

app.Run();

// ================= helpers =================

static bool AllowProduction() => Environment.GetEnvironmentVariable("ALLOW_PRODUCTION") == "true";

static bool TokenEquals(string provided, string expected)
{
    var a = SHA256.HashData(Encoding.UTF8.GetBytes(provided ?? ""));
    var b = SHA256.HashData(Encoding.UTF8.GetBytes(expected));
    return CryptographicOperations.FixedTimeEquals(a, b);
}

IResult Bad(string code) => Results.Json(new { error = code }, json, statusCode: 400);
IResult ForbiddenProduction() => Results.Json(new { error = "production_disabled", message = "Defina ALLOW_PRODUCTION=true no servico para emitir em producao." }, json, statusCode: 403);
IResult Unavailable() => Results.Json(new { error = "unavailable", message = "Servico fiscal indisponivel ou SEFAZ inacessivel." }, json, statusCode: 502);
IResult ErrorResult(FiscalException ex) => Results.Json(new { error = ex.Code, message = ex.Message }, json, statusCode: ex.StatusCode);

static string Digits(string? v) => Regex.Replace(v ?? "", @"[^0-9]", "");
static string FirstNonEmpty(params string?[] values) => values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v)) ?? "";

static TipoAmbiente ParseAmbiente(string? v) => (v ?? "2").Trim() switch
{
    "1" or "producao" or "production" => TipoAmbiente.Producao,
    "2" or "homologacao" or "homologation" => TipoAmbiente.Homologacao,
    _ => throw new FiscalException("invalid_environment", "Ambiente invalido (use 1=producao ou 2=homologacao).", 400),
};

static Estado ParseUf(string? v)
{
    var uf = (v ?? "").Trim().ToUpperInvariant();
    if (uf.Length == 2 && Enum.TryParse<Estado>(uf, out var byName)) return byName;
    if (int.TryParse(uf, out var code) && Enum.IsDefined(typeof(Estado), code)) return (Estado)code;
    // Alguns callers enviam o codigo IBGE da UF (ex.: "35"). Enum.TryParse por nome cobre siglas;
    // numerico tambem e aceito acima se definido no enum por valor.
    throw new FiscalException("invalid_uf", "UF invalida.", 400);
}

static ServicosNFe CreateService(Estado uf, ModeloDocumento modelo, X509Certificate2 cert, TipoAmbiente ambiente) =>
    new(new ConfiguracaoServico
    {
        cUF = uf,
        tpAmb = ambiente,
        ModeloDocumento = modelo,
        tpEmis = TipoEmissao.teNormal,
        ValidarCertificadoDoServidor = true,
        VersaoNFeAutorizacao = VersaoServico.Versao400,
        VersaoNfeConsultaProtocolo = VersaoServico.Versao400,
        VersaoNfeStatusServico = VersaoServico.Versao400,
        RemoverAcentos = false,
    }, cert);

static X509Certificate2 LoadCertificate(CredentialReq? credential)
{
    if (credential is not null && !string.IsNullOrWhiteSpace(credential.PfxBase64))
    {
        var bytes = Convert.FromBase64String(credential.PfxBase64);
        try { return new X509Certificate2(bytes, credential.Password, X509KeyStorageFlags.EphemeralKeySet); }
        finally { CryptographicOperations.ZeroMemory(bytes); }
    }
    var path = Environment.GetEnvironmentVariable("FISCAL_A1_PATH");
    if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path))
        throw new FiscalException("certificate_not_configured", "Certificado nao enviado na requisicao nem configurado no servico (FISCAL_A1_PATH).", 400);
    return new X509Certificate2(path, Environment.GetEnvironmentVariable("FISCAL_A1_PASSWORD"), X509KeyStorageFlags.EphemeralKeySet);
}

static bool IsUsable(X509Certificate2 certificate) =>
    certificate.HasPrivateKey && DateTime.Now >= certificate.NotBefore && DateTime.Now <= certificate.NotAfter;

static bool MatchesCnpj(X509Certificate2 certificate, string cnpj)
{
    var extension = certificate.Extensions["2.5.29.17"];
    if (extension is null) return false;
    var names = new AsnReader(extension.RawData, AsnEncodingRules.DER).ReadSequence();
    var custom = new Asn1Tag(TagClass.ContextSpecific, 0, isConstructed: true);
    while (names.HasData)
    {
        if (!names.PeekTag().HasSameClassAndValue(custom)) { names.ReadEncodedValue(); continue; }
        var otherName = names.ReadSequence(custom);
        if (otherName.ReadObjectIdentifier() != "2.16.76.1.3.3") continue;
        var value = otherName.ReadSequence(custom);
        var tag = value.PeekTag();
        var document = tag.HasSameClassAndValue(Asn1Tag.PrimitiveOctetString)
            ? Encoding.ASCII.GetString(value.ReadOctetString())
            : value.ReadCharacterString((UniversalTagNumber)tag.TagValue);
        return document == cnpj;
    }
    return false;
}

static string Truncate(string? v, int max) { var s = (v ?? "").Trim(); return s.Length <= max ? s : s[..max]; }

static (string street, string number) SplitStreet(string? address)
{
    var parts = (address ?? "").Split(',', 2);
    var street = parts[0].Trim();
    var number = parts.Length > 1 && !string.IsNullOrWhiteSpace(parts[1]) ? parts[1].Trim() : "S/N";
    return (street, number);
}

static string BuildQrPayload(string chave, TipoAmbiente ambiente, string cscId, string cscToken)
{
    // NT NFC-e QR Code v2: SHA1(chave + versao + tpAmb + idCSC + CSC) em hex maiusculo.
    var raw = chave + "2" + (int)ambiente + cscId + cscToken;
    var hash = Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(raw)));
    return $"{chave}|2|{(int)ambiente}|{cscId}-{hash}";
}

static NFe.Classes.NFe BuildNote(EmitReq req, Estado uf, long cMunFG, TipoAmbiente ambiente, long numero, string cNF, string crt)
{
    var company = req.Company;
    var (street, streetNumber) = SplitStreet(company.Address);
    var ender = new enderEmit
    {
        xLgr = Truncate(FirstNonEmpty(company.Street, street), 60),
        nro = Truncate(FirstNonEmpty(company.StreetNumber, streetNumber), 60),
        xCpl = Truncate(company.Complement, 60),
        xBairro = Truncate(FirstNonEmpty(company.District, "CENTRO"), 60),
        cMun = cMunFG,
        xMun = Truncate(company.City, 60),
        UF = Enum.Parse<Estado>(FirstNonEmpty(company.State, uf.ToString())),
        CEP = Digits(company.PostalCode),
        cPais = 1058,
        xPais = "BRASIL",
        fone = string.IsNullOrWhiteSpace(Digits(company.Phone)) ? null : long.Parse(Digits(company.Phone)),
    };

    var details = new List<det>();
    var index = 0;
    foreach (var item in req.Sale.Items)
    {
        index++;
        var origin = int.TryParse(item.Product.Origin, out var o) && Enum.IsDefined(typeof(OrigemMercadoria), o)
            ? (OrigemMercadoria)o : OrigemMercadoria.OmNacional;
        details.Add(new det
        {
            nItem = index,
            prod = new prod
            {
                cProd = Truncate(item.Product.Code, 60),
                cEAN = string.IsNullOrWhiteSpace(item.Product.Barcode) ? "SEM GTIN" : item.Product.Barcode,
                xProd = Truncate(item.Product.Name, 120),
                NCM = Digits(item.Product.Ncm).PadLeft(8, '0'),
                CEST = string.IsNullOrWhiteSpace(item.Product.Cest) ? null : Digits(item.Product.Cest),
                CFOP = 5102,
                uCom = string.IsNullOrWhiteSpace(item.Product.Unit) ? "UN" : item.Product.Unit,
                qCom = item.Quantity,
                vUnCom = item.UnitPrice,
                vProd = item.Total,
                cEANTrib = string.IsNullOrWhiteSpace(item.Product.Barcode) ? "SEM GTIN" : item.Product.Barcode,
                uTrib = string.IsNullOrWhiteSpace(item.Product.Unit) ? "UN" : item.Product.Unit,
                qTrib = item.Quantity,
                vUnTrib = item.UnitPrice,
                indTot = IndicadorTotal.ValorDoItemCompoeTotalNF,
            },
            imposto = new imposto
            {
                ICMS = new ICMS
                {
                    TipoICMS = new ICMSSN102
                    {
                        orig = origin,
                        CSOSN = item.Product.TaxGroup?.Trim().ToUpperInvariant() == "A" ? Csosnicms.Csosn103 : Csosnicms.Csosn102,
                    },
                },
                PIS = new PIS { TipoPIS = new PISOutr { CST = CSTPIS.pis49, vBC = 0m, pPIS = 0m, vPIS = 0m } },
                COFINS = new COFINS { TipoCOFINS = new COFINSOutr { CST = CSTCOFINS.cofins49, vBC = 0m, pCOFINS = 0m, vCOFINS = 0m } },
            },
        });
    }

    var vProd = details.Sum(d => d.prod.vProd);
    var vDesc = req.Sale.Discount;
    var payments = (req.Sale.Payments is { Count: > 0 } ? req.Sale.Payments : [new PaymentReq(req.Sale.PaymentMethod, req.Sale.Total)])
        .Select(p => new detPag { tPag = MapPayment(p.Method), vPag = p.Amount })
        .ToList();

    var note = new NFe.Classes.NFe
    {
        infNFe = new infNFe
        {
            versao = "4.00",
            ide = new ide
            {
                cUF = uf,
                cNF = cNF,
                natOp = "VENDA",
                mod = ModeloDocumento.NFCe,
                serie = req.Config.NfceSeries,
                nNF = numero,
                dhEmi = req.Sale.Date,
                tpNF = TipoNFe.tnSaida,
                cMunFG = cMunFG,
                tpImp = TipoImpressao.tiNFCe,
                tpEmis = TipoEmissao.teNormal,
                tpAmb = ambiente,
                finNFe = FinalidadeNFe.fnNormal,
                indFinal = ConsumidorFinal.cfConsumidorFinal,
                indPres = PresencaComprador.pcPresencial,
                procEmi = ProcessoEmissao.peAplicativoContribuinte,
                verProc = "PDVMASTER_1.0",
            },
            emit = new emit
            {
                CNPJ = Digits(company.Cnpj),
                xNome = Truncate(company.CorporateName, 60),
                xFant = Truncate(FirstNonEmpty(company.FantasyName, company.CorporateName), 60),
                enderEmit = ender,
                IE = Digits(company.Ie ?? ""),
                IM = string.IsNullOrWhiteSpace(Digits(company.Im ?? "")) ? null : Digits(company.Im!),
                CRT = crt == "2" ? CRT.SimplesNacionalExcessoSublimite : CRT.SimplesNacional,
            },
            det = details,
            total = new total
            {
                ICMSTot = new ICMSTot
                {
                    vBC = 0m, vICMS = 0m, vBCST = 0m, vST = 0m,
                    vProd = vProd, vFrete = 0m, vSeg = 0m, vDesc = vDesc,
                    vII = 0m, vIPI = 0m, vPIS = 0m, vCOFINS = 0m, vOutro = 0m,
                    vNF = vProd - vDesc,
                },
            },
            pag = [new pag { detPag = payments, vTroco = req.Sale.Change is > 0 ? req.Sale.Change : null }],
        },
    };

    var customer = req.Sale.Customer;
    var doc = Digits(customer?.Document ?? "");
    if (doc.Length is 11 or 14 && !string.IsNullOrWhiteSpace(customer!.Name))
    {
        note.infNFe.dest = new dest(VersaoServico.Versao400)
        {
            CPF = doc.Length == 11 ? doc : null,
            CNPJ = doc.Length == 14 ? doc : null,
            xNome = Truncate(customer.Name, 60),
            indIEDest = string.IsNullOrWhiteSpace(customer.StateRegistration) ? indIEDest.NaoContribuinte : indIEDest.ContribuinteICMS,
            IE = string.IsNullOrWhiteSpace(customer.StateRegistration) ? null : Digits(customer.StateRegistration),
        };
    }
    return note;
}

static FormaPagamento MapPayment(string? method) => (method ?? "").Trim().ToUpperInvariant() switch
{
    "PIX" => FormaPagamento.fpPagamentoInstantaneoPIXDinamico,
    "CREDIT" => FormaPagamento.fpCartaoCredito,
    "CARD" => FormaPagamento.fpCartaoCredito,
    "DEBIT" => FormaPagamento.fpCartaoDebito,
    "CASH" => FormaPagamento.fpDinheiro,
    _ => FormaPagamento.fpDinheiro,
};

sealed class FiscalException(string code, string message, int statusCode = 400) : Exception(message)
{
    public string Code { get; } = code;
    public int StatusCode { get; } = statusCode;
}

static class Numbering
{
    private static readonly object Gate = new();
    private static Dictionary<string, long>? _counters;
    private static string FilePath => Path.Combine(
        Environment.GetEnvironmentVariable("FISCAL_DATA_DIR") ?? Path.Combine(AppContext.BaseDirectory, "data"),
        "numbering.json");

    public static long Next(string cnpj, int serie, TipoAmbiente ambiente)
    {
        lock (Gate)
        {
            _counters ??= Load();
            var key = $"{cnpj}|{serie}|{(int)ambiente}";
            var next = (_counters.GetValueOrDefault(key) + 1);
            _counters[key] = next;
            Save();
            return next;
        }
    }

    private static Dictionary<string, long> Load()
    {
        try
        {
            if (File.Exists(FilePath))
                return JsonSerializer.Deserialize<Dictionary<string, long>>(File.ReadAllText(FilePath)) ?? [];
        }
        catch { /* arquivo corrompido: recomeca do zero */ }
        return [];
    }

    private static void Save()
    {
        var path = FilePath;
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(_counters));
        File.Move(tmp, path, overwrite: true);
    }
}

// ---------- DTOs (espelham SaleData/CompanyData/FiscalConfig do PDV Master) ----------
record Coordinate(string? X = null);
record CredentialReq(string? PfxBase64 = null, string? Password = null, string? Cnpj = null, string? Uf = null);
record CompanyReq(string CorporateName, string? FantasyName, string Cnpj, string? Ie, string? Im, string TaxRegime,
    string Address, string? Phone, string? PostalCode, string? City, string? State, string? MunicipalityCode,
    string? Street = null, string? StreetNumber = null, string? Complement = null, string? District = null);
record ConfigReq(string Environment, int NfceSeries, string? CscId = null, string? CscToken = null);
record CustomerReq(string? Document = null, string? Name = null, string? StateRegistration = null);
record ProductReq(string Code, string? Barcode, string Name, string Ncm, string? Cest, string Origin, string TaxGroup, string Unit);
record ItemReq(ProductReq Product, decimal Quantity, decimal UnitPrice, decimal Discount, decimal Total);
record PaymentReq(string Method, decimal Amount);
record SaleReq(string Id, DateTimeOffset Date, decimal Subtotal, decimal Discount, decimal Total, string PaymentMethod,
    CustomerReq? Customer = null, List<ItemReq>? Items = null, List<PaymentReq>? Payments = null, decimal? Change = null)
{
    public List<ItemReq> Items { get; init; } = Items ?? [];
}
record EmitReq(SaleReq Sale, CompanyReq Company, ConfigReq Config, CredentialReq? Credential = null, long? NumeroNFe = null, string? Cnf = null);
record CancelReq(string AccessKey, string? Protocol, string Justificativa, string Cnpj, string? Environment = null, CredentialReq? Credential = null);
record QueryReq(string AccessKey, string? Cnpj = null, string? Environment = null, CredentialReq? Credential = null);
record StatusReq(string Uf, string? Cnpj = null, string? Environment = null, CredentialReq? Credential = null);
record InspectReq(string Cnpj, CredentialReq? Credential = null);
