let cidadesMonitoradas = [];

let limiteQuentes = 20;
let limiteSensacao = 20;
let limiteFrias = 20;

function obterSensacao(cidade) {
    const valor = Number(cidade.sensacao);
    return Number.isFinite(valor) ? valor : Number(cidade.temperatura);
}

async function carregarTemperaturas() {
    const hotList = document.getElementById("hotList");
    const feelsList = document.getElementById("feelsList");
    const coldList = document.getElementById("coldList");

    try {
        const resposta = await fetch(`./temperaturas.json?t=${Date.now()}`);

        if (!resposta.ok) {
            throw new Error("Erro ao buscar temperaturas");
        }

        const dados = await resposta.json();

        // O arquivo JSON armazena as cidades dentro de "temperaturas".
        const cidades = dados.temperaturas;

        if (!Array.isArray(cidades)) {
            throw new Error("Formato de dados inválido");
        }

        cidadesMonitoradas = cidades;

        atualizarPesquisa();

        if (cidades.length === 0) {
            throw new Error("Nenhuma temperatura disponível");
        }

        atualizarRankings();

        document.getElementById("totalCities").textContent = cidades.length;

        const quentes = [...cidades].sort(
            (a, b) => b.temperatura - a.temperatura
        );

        const sensacoes = [...cidades].sort(
            (a, b) => obterSensacao(b) - obterSensacao(a)
        );

        const frias = [...cidades].sort(
            (a, b) => a.temperatura - b.temperatura
        );

        const maior = quentes[0];
        const maiorSensacao = sensacoes[0];
        const menor = frias[0];

        document.getElementById("maxTemp").textContent =
            formatarTemperatura(maior.temperatura);

        document.getElementById("maxCity").textContent =
            `${maior.nome} - ${maior.estado}`;

        const maxFeelsEl = document.getElementById("maxFeels");
        const maxFeelsCityEl = document.getElementById("maxFeelsCity");
        if (maxFeelsEl && maxFeelsCityEl) {
            maxFeelsEl.textContent =
                formatarTemperatura(obterSensacao(maiorSensacao));
            maxFeelsCityEl.textContent =
                `${maiorSensacao.nome} - ${maiorSensacao.estado}`;
        }

        document.getElementById("minTemp").textContent =
            formatarTemperatura(menor.temperatura);

        document.getElementById("minCity").textContent =
            `${menor.nome} - ${menor.estado}`;

        document.getElementById("lastUpdate").textContent =
            dados.ultimaAtualizacao
                ? "Atualizado em " +
                  new Date(dados.ultimaAtualizacao).toLocaleTimeString("pt-BR")
                : "Carregando temperaturas...";

    } catch (erro) {
        console.error("Erro:", erro);

        if (cidadesMonitoradas.length === 0) {
            if (hotList) {
                hotList.innerHTML = '<div class="error">Erro ao carregar temperaturas.</div>';
            }
            if (feelsList) {
                feelsList.innerHTML = '<div class="error">Erro ao carregar sensações.</div>';
            }
            if (coldList) {
                coldList.innerHTML = '<div class="error">Erro ao carregar temperaturas.</div>';
            }
        }
    }
}

function atualizarRankings() {
    const quentes = [...cidadesMonitoradas]
        .sort((a, b) => b.temperatura - a.temperatura)
        .slice(0, limiteQuentes);

    const sensacoes = [...cidadesMonitoradas]
        .sort((a, b) => obterSensacao(b) - obterSensacao(a))
        .slice(0, limiteSensacao);

    const frias = [...cidadesMonitoradas]
        .sort((a, b) => a.temperatura - b.temperatura)
        .slice(0, limiteFrias);

    mostrarRanking("hotList", quentes);
    mostrarRanking("feelsList", sensacoes);
    mostrarRanking("coldList", frias);
}

function mostrarRanking(elementoId, lista) {
    const container = document.getElementById(elementoId);
    if (!container) return;

    const classeCor =
        elementoId === "hotList"
            ? "hot-temp"
            : elementoId === "feelsList"
                ? "feels-temp"
                : "cold-temp";

    container.innerHTML = lista
        .map((cidade, indice) => {
            const valor =
                elementoId === "feelsList"
                    ? obterSensacao(cidade)
                    : cidade.temperatura;

            const extra =
                elementoId === "feelsList" && Number.isFinite(Number(cidade.sensacao))
                    ? ` • real ${formatarTemperatura(cidade.temperatura)}`
                    : "";

            return `
        <div class="city-row">
            <div class="position">
                ${indice + 1}
            </div>

            <div class="city-info">
                <div class="city-name">
                    ${cidade.nome}
                </div>

                <div class="city-state">
                    ${cidade.estado}${extra}
                </div>
            </div>

            <div class="city-temp ${classeCor}">
                ${formatarTemperatura(valor)}
            </div>
        </div>
    `;
        })
        .join("");
}

function formatarTemperatura(temperatura) {
    return Number(temperatura).toFixed(1).replace(".", ",") + "°C";
}


// ============================================================
// PESQUISA
// ============================================================

function atualizarPesquisa() {
    const campo = document.getElementById("citySearch");
    const resultados = document.getElementById("searchResults");

    if (!campo || !resultados) {
        return;
    }

    const busca = campo.value
        .trim()
        .toLocaleLowerCase("pt-BR")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");

    if (!busca) {
        resultados.innerHTML = "";
        resultados.style.display = "none";
        return;
    }

    const encontrados = cidadesMonitoradas
        .filter((cidade) =>
            `${cidade.nome} ${cidade.estado}`
                .toLocaleLowerCase("pt-BR")
                .normalize("NFD")
                .replace(/[\u0300-\u036f]/g, "")
                .includes(busca)
        )
        .slice(0, 10);

    if (encontrados.length === 0) {
        resultados.innerHTML =
            '<div class="search-empty">Nenhuma cidade encontrada com temperatura disponível.</div>';
    } else {
        resultados.innerHTML = encontrados
            .map((cidade) => {
                const temSensacao = Number.isFinite(Number(cidade.sensacao));
                const detalheSensacao = temSensacao
                    ? ` • Sensação ${formatarTemperatura(cidade.sensacao)}`
                    : "";

                return `
            <div class="search-result">
                <div>
                    <strong>${cidade.nome}</strong>
                    <span>${cidade.estado}${detalheSensacao}</span>
                </div>

                <b>${formatarTemperatura(cidade.temperatura)}</b>
            </div>
        `;
            })
            .join("");
    }

    resultados.style.display = "block";
}


// ============================================================
// SELETORES DE LIMITE
// ============================================================

document.getElementById("hotLimit")?.addEventListener("change", function () {
    limiteQuentes = Number(this.value);
    atualizarRankings();
});

document.getElementById("feelsLimit")?.addEventListener("change", function () {
    limiteSensacao = Number(this.value);
    atualizarRankings();
});

document.getElementById("coldLimit")?.addEventListener("change", function () {
    limiteFrias = Number(this.value);
    atualizarRankings();
});


// ============================================================
// PESQUISA
// ============================================================

document.getElementById("citySearch")?.addEventListener("input", atualizarPesquisa);


// ============================================================
// CARREGAMENTO INICIAL E ATUALIZAÇÃO AUTOMÁTICA (5 MIN)
// ============================================================

carregarTemperaturas();
setInterval(carregarTemperaturas, 5 * 60 * 1000);