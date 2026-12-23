const fs = require("fs");
const path = require("path");

const ARQUIVO_MUNICIPIOS = path.join(__dirname, "municipios.json");
const ARQUIVO_DADOS = path.join(__dirname, "temperaturas.json");

const USER_AGENT = "BrasilTemperaturas/1.0 levezaodapeste@gmail.com";
const INTERVALO_ENTRE_CONSULTAS = 75;
const INTERVALO_ERRO = 5000;
const INTERVALO_429 = 60000;
const EXPIRES_MINIMO = 60000;
const MAX_TENTATIVAS = 3;

const municipios = JSON.parse(fs.readFileSync(ARQUIVO_MUNICIPIOS, "utf8"));
if (!Array.isArray(municipios)) {
    throw new Error("municipios.json não contém um array.");
}

function esperar(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function obterExpires(resposta) {
    const expiresHeader = resposta.headers.get("expires");
    if (expiresHeader) {
        const timestamp = Date.parse(expiresHeader);
        if (Number.isFinite(timestamp)) return timestamp;
    }
    return Date.now() + 30 * 60 * 1000;
}

function calcularSensacaoTermica(tempC, umidade, ventoMs) {
    if (!Number.isFinite(tempC)) return tempC;

    // Heat Index (índice de calor) quando >= 27°C e umidade >= 40%
    if (tempC >= 27 && Number.isFinite(umidade) && umidade >= 40) {
        const T = tempC;
        const R = umidade;
        const hi =
            -8.78469475556 +
            1.61139411 * T +
            2.33854883889 * R -
            0.14611605 * T * R -
            0.012308094 * T * T -
            0.0164248277778 * R * R +
            0.002211732 * T * T * R +
            0.00072546 * T * R * R -
            0.000003582 * T * T * R * R;
        return Number(hi.toFixed(1));
    }

    // Wind Chill (sensação de frio com vento) quando <= 10°C
    if (tempC <= 10 && Number.isFinite(ventoMs) && ventoMs > 1.3) {
        const vKmh = ventoMs * 3.6;
        const wc =
            13.12 +
            0.6215 * tempC -
            11.37 * Math.pow(vKmh, 0.16) +
            0.3965 * tempC * Math.pow(vKmh, 0.16);
        return Number(wc.toFixed(1));
    }

    return Number(tempC.toFixed(1));
}

async function consultarCidade(cidade) {
    const latitude = Number(cidade.latitude);
    const longitude = Number(cidade.longitude);

    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        throw new Error("Latitude/longitude inválida.");
    }

    const url =
        "https://api.met.no/weatherapi/locationforecast/2.0/compact" +
        `?lat=${latitude.toFixed(4)}&lon=${longitude.toFixed(4)}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    try {
        const resposta = await fetch(url, {
            method: "GET",
            headers: { "User-Agent": USER_AGENT },
            signal: controller.signal,
        });

        if (resposta.status === 429) throw new Error("HTTP 429 - limite de requisições.");
        if (resposta.status === 403) throw new Error("HTTP 403 - acesso negado.");
        if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);

        const dados = await resposta.json();
        const serie = dados?.properties?.timeseries;
        if (!Array.isArray(serie) || serie.length === 0) {
            throw new Error("Previsão horária não encontrada.");
        }

        const agora = Date.now();
        let registroMaisProximo = null;
        let menorDiferenca = Infinity;

        for (const registro of serie) {
            const instante = Date.parse(registro?.time);
            const valor = registro?.data?.instant?.details?.air_temperature;
            if (!Number.isFinite(instante) || !Number.isFinite(Number(valor))) continue;

            const diferenca = Math.abs(instante - agora);
            if (diferenca < menorDiferenca) {
                menorDiferenca = diferenca;
                registroMaisProximo = registro;
            }
        }

        const details = registroMaisProximo?.data?.instant?.details;
        const temperatura = details?.air_temperature;
        const umidade = Number(details?.relative_humidity);
        const vento = Number(details?.wind_speed);

        if (!registroMaisProximo || !Number.isFinite(Number(temperatura))) {
            throw new Error("Temperatura não encontrada na previsão.");
        }

        const tempNum = Number(temperatura);
        const sensacao = calcularSensacaoTermica(tempNum, umidade, vento);

        return {
            temperatura: tempNum,
            sensacao,
            umidade: Number.isFinite(umidade) ? umidade : null,
            vento: Number.isFinite(vento) ? vento : null,
            forecastTime: registroMaisProximo.time,
            fetchedAt: Date.now(),
            expires: obterExpires(resposta),
        };
    } finally {
        clearTimeout(timeout);
    }
}

function carregarExistentes() {
    if (!fs.existsSync(ARQUIVO_DADOS)) return [];
    try {
        const dados = JSON.parse(fs.readFileSync(ARQUIVO_DADOS, "utf8"));
        return Array.isArray(dados.temperaturas) ? dados.temperaturas : [];
    } catch {
        return [];
    }
}

async function main() {
    const existentes = carregarExistentes();
    const mapa = new Map(existentes.map((item) => [String(item.codigo), item]));

    let atualizadas = 0;
    let reaproveitadas = 0;
    let falhas = 0;

    console.log(`Total de municípios: ${municipios.length}`);

    for (let i = 0; i < municipios.length; i++) {
        const cidade = municipios[i];
        const codigo = String(cidade.codigo_ibge);
        const atual = mapa.get(codigo);
        const agora = Date.now();

        if (
            atual &&
            Number.isFinite(Number(atual.expires)) &&
            Number(atual.expires) > agora &&
            Number.isFinite(Number(atual.sensacao))
        ) {
            reaproveitadas++;
            continue;
        }

        let sucesso = false;

        for (let tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
            try {
                const resultado = await consultarCidade(cidade);
                const expires = Math.max(Number(resultado.expires) || 0, Date.now() + EXPIRES_MINIMO);

                mapa.set(codigo, {
                    codigo,
                    nome: cidade.nome_municipio,
                    estado: cidade.estado,
                    temperatura: resultado.temperatura,
                    sensacao: resultado.sensacao,
                    umidade: resultado.umidade,
                    vento: resultado.vento,
                    forecastTime: resultado.forecastTime,
                    fetchedAt: resultado.fetchedAt,
                    expires,
                    lastModified: null,
                });

                atualizadas++;
                sucesso = true;
                if ((atualizadas % 100) === 0 || i === municipios.length - 1) {
                    console.log(`[${i + 1}/${municipios.length}] Atualizadas: ${atualizadas} | Cache: ${reaproveitadas}`);
                }
                break;
            } catch (erro) {
                console.error(
                    `[${i + 1}/${municipios.length}] ${cidade.nome_municipio} - ${cidade.estado} (tentativa ${tentativa}/${MAX_TENTATIVAS}): ${erro.message}`
                );
                if (tentativa < MAX_TENTATIVAS) {
                    await esperar(erro.message.includes("429") ? INTERVALO_429 : INTERVALO_ERRO);
                }
            }
        }

        if (!sucesso) falhas++;
        await esperar(INTERVALO_ENTRE_CONSULTAS);
    }

    const saida = {
        temperaturas: Array.from(mapa.values()),
        ultimaAtualizacao: Date.now(),
    };

    fs.writeFileSync(ARQUIVO_DADOS, JSON.stringify(saida), "utf8");
    atualizarHistoricoDiario(saida.temperaturas);

    console.log(
        `Concluído! Total salvo: ${saida.temperaturas.length} | Atualizadas: ${atualizadas} | Cache: ${reaproveitadas} | Falhas: ${falhas}`
    );
}

    const HISTORICO_PATH = path.join(__dirname, 'historico_diario.json');

function obterDataHoraBrasilia() {
  const agora = new Date();
  const data = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(agora);

  const hora = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(agora);

  return { data, hora };
}

function atualizarRankingCategoria(listaAtual, novosItens, modo = 'max', limite = 10) {
  const mapa = new Map();

  for (const item of [...listaAtual, ...novosItens]) {
    if (typeof item.valor !== 'number' || Number.isNaN(item.valor)) continue;
    const chave = `${item.cidade}|${item.uf}`;
    const existente = mapa.get(chave);

    if (!existente) {
      mapa.set(chave, item);
    } else if (modo === 'max' && item.valor > existente.valor) {
      mapa.set(chave, item);
    } else if (modo === 'min' && item.valor < existente.valor) {
      mapa.set(chave, item);
    }
  }

  return Array.from(mapa.values())
    .sort((a, b) => (modo === 'max' ? b.valor - a.valor : a.valor - b.valor))
    .slice(0, limite);
}

function atualizarHistoricoDiario(registros) {
  let historico = {};
  if (fs.existsSync(HISTORICO_PATH)) {
    try {
      historico = JSON.parse(fs.readFileSync(HISTORICO_PATH, 'utf8'));
    } catch {
      historico = {};
    }
  }

  const { data, hora } = obterDataHoraBrasilia();
  const dia = historico[data] || { quentes: [], frias: [], sensacao: [] };

  const listaTemp = [];
  const listaSensacao = [];

  for (const r of registros) {
    // Ajuste os nomes dos campos conforme o seu temperaturas.json
    const cidade = r.cidade || r.nome;
    const uf = r.uf || r.estado;
    const temp = r.temperatura ?? r.temp;
    const sens = r.sensacao ?? r.sensacaoTermica ?? temp;

    if (typeof temp === 'number') {
      listaTemp.push({ cidade, uf, valor: temp, hora });
    }
    if (typeof sens === 'number') {
      listaSensacao.push({ cidade, uf, valor: sens, hora });
    }
  }

  historico[data] = {
    quentes: atualizarRankingCategoria(dia.quentes, listaTemp, 'max', 10),
    frias: atualizarRankingCategoria(dia.frias, listaTemp, 'min', 10),
    sensacao: atualizarRankingCategoria(dia.sensacao, listaSensacao, 'max', 10),
  };

  fs.writeFileSync(HISTORICO_PATH, JSON.stringify(historico, null, 2), 'utf8');
  console.log(`Histórico diário atualizado para ${data}`);
}

main().catch((erro) => {
    console.error("Erro fatal:", erro);
    process.exit(1);
});