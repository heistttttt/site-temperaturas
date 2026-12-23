const express=require("express");
const fs=require("fs");
const path=require("path");

const app=express();
const PORT=process.env.PORT || 3000;

// Em hospedagem com volume persistente, defina DATA_DIR (ex.: /data).
// Localmente, o projeto continua usando a própria pasta.
const DATA_DIR=process.env.DATA_DIR || __dirname;
fs.mkdirSync(DATA_DIR,{recursive:true});

const ARQUIVO_MUNICIPIOS=path.join(__dirname,"municipios.json");
const ARQUIVO_DADOS=path.join(DATA_DIR,"temperaturas.json");
const ARQUIVO_LOCK=path.join(DATA_DIR,".server.lock");

const ARQUIVO_DADOS_INICIAL=path.join(__dirname,"temperaturas.json");

if(DATA_DIR!==__dirname && !fs.existsSync(ARQUIVO_DADOS) && fs.existsSync(ARQUIVO_DADOS_INICIAL)){
    fs.copyFileSync(ARQUIVO_DADOS_INICIAL,ARQUIVO_DADOS);
}


const USER_AGENT="BrasilTemperaturas/1.0 levezaodapeste@gmail.com";
const INTERVALO_ENTRE_CONSULTAS=75;
const INTERVALO_ERRO=10000;
const INTERVALO_429=60000;
const EXPIRES_MINIMO=60000;

let municipios=[];
let temperaturas=[];
let ultimaAtualizacao=0;
let proximaTentativa=0;

let primeiroCiclo=true;
let primeiroCicloConcluido=false;
let indicePrimeiroCiclo=0;

let progresso=0;
let atualizando=false;

let indiceExpires=0;

/*
============================================================
LOTE
============================================================

temperaturas = lote atualmente publicado para o site.

temperaturasPendentes = próximo lote que está sendo montado.

O site/API NUNCA usa temperaturasPendentes.

Somente quando o ciclo termina:
    temperaturas = temperaturasPendentes

Assim as 5570 temperaturas mudam de uma vez.
============================================================
*/

let temperaturasPendentes=null;
let cicloLoteAtivo=false;


// ============================================================
// MUNICÍPIOS
// ============================================================

try{
    municipios=JSON.parse(
        fs.readFileSync(
            ARQUIVO_MUNICIPIOS,
            "utf8"
        )
    );

    if(!Array.isArray(municipios)){
        throw new Error(
            "municipios.json não contém um array."
        );
    }
}catch(erro){
    console.error(
        "Erro ao carregar municipios.json:",
        erro.message
    );
    process.exit(1);
}

console.log(
    `Total de municípios: ${municipios.length}`
);


// ============================================================
// LOCK
// ============================================================

function criarLockServidor(){

    // Tenta criar o lock de forma atômica. Se outro processo o criar
    // entre a verificação e a escrita, trata EEXIST lendo o lock existente.
    for(let tentativa=0; tentativa<2; tentativa++){

        try{
            fs.writeFileSync(
                ARQUIVO_LOCK,
                JSON.stringify({
                    pid:process.pid,
                    iniciadoEm:new Date().toISOString()
                },null,4),
                {flag:"wx"}
            );

            console.log(`[PID ${process.pid}] Lock criado.`);
            return true;

        }catch(erro){
            if(erro.code!=="EEXIST"){
                console.error("Erro ao criar lock:",erro.message);
                return false;
            }
        }

        let lock;
        try{
            lock=JSON.parse(fs.readFileSync(ARQUIVO_LOCK,"utf8"));
        }catch(_){
            // Arquivo incompleto/inválido: pode ser removido e recriado.
            try{ fs.unlinkSync(ARQUIVO_LOCK); }catch(__){}
            continue;
        }

        const pid=Number(lock.pid);

        // O mesmo PID não pode representar outro processo neste runtime;
        // nesse caso, o arquivo é um resíduo de uma execução anterior.
        if(pid && pid!==process.pid){
            try{
                process.kill(pid,0);
                console.error("ERRO: já existe outro servidor rodando. PID encontrado:",pid);
                return false;
            }catch(_){
                console.log(`Lock antigo encontrado para PID ${pid}; removendo.`);
            }
        }else{
            console.log("Lock antigo ou sem PID válido encontrado; removendo.");
        }

        try{ fs.unlinkSync(ARQUIVO_LOCK); }catch(_){ }
    }

    // Não iniciar sem conseguir adquirir o lock.
    console.error("Não foi possível adquirir o lock do servidor após duas tentativas.");
    return false;
}

// ============================================================
// REMOVER LOCK
// ============================================================

function removerLockServidor(){

    try{

        if(!fs.existsSync(ARQUIVO_LOCK)){
            return;
        }

        const lock=JSON.parse(
            fs.readFileSync(
                ARQUIVO_LOCK,
                "utf8"
            )
        );

        const pid=Number(lock.pid);

        if(pid===process.pid){

            fs.unlinkSync(
                ARQUIVO_LOCK
            );

            console.log(
                `[PID ${process.pid}] Lock removido.`
            );
        }

    }catch(erro){

        try{
            fs.unlinkSync(ARQUIVO_LOCK);
        }catch(_){}
    }
}


// ============================================================
// ENCONTRAR REGISTRO
// ============================================================

function encontrarRegistro(
    codigo,
    lista=temperaturas
){

    const codigoString=String(codigo);

    return lista.find(
        item =>
            String(item.codigo)===codigoString
    );
}


// ============================================================
// SALVAR DADOS
// ============================================================

function salvarDados(){

    try{

        const dados={
            temperaturas:temperaturas,
            ultimaAtualizacao:ultimaAtualizacao,
            proximaTentativa:proximaTentativa,

            primeiroCicloConcluido:
                primeiroCicloConcluido,

            indicePrimeiroCiclo:
                indicePrimeiroCiclo,

            temperaturasPendentes:
                temperaturasPendentes,

            cicloLoteAtivo:
                cicloLoteAtivo
        };

        fs.writeFileSync(
            ARQUIVO_DADOS,
            JSON.stringify(
                dados,
                null,
                4
            ),
            "utf8"
        );

    }catch(erro){

        console.error(
            "Erro ao salvar dados:",
            erro.message
        );
    }
}


// ============================================================
// CARREGAR DADOS
// ============================================================

function carregarDados(){

    if(!fs.existsSync(ARQUIVO_DADOS)){

        console.log(
            "Nenhum arquivo de dados encontrado."
        );

        temperaturas=[];
        ultimaAtualizacao=0;
        proximaTentativa=0;

        primeiroCiclo=true;
        primeiroCicloConcluido=false;
        indicePrimeiroCiclo=0;

        indiceExpires=0;
        progresso=0;

        temperaturasPendentes=null;
        cicloLoteAtivo=false;

        return;
    }

    try{

        const dados=JSON.parse(
            fs.readFileSync(
                ARQUIVO_DADOS,
                "utf8"
            )
        );

        temperaturas=
            Array.isArray(dados.temperaturas)
                ? dados.temperaturas
                : [];

        ultimaAtualizacao=
            Number(dados.ultimaAtualizacao)||0;

        proximaTentativa=
            Number(dados.proximaTentativa)||0;

        temperaturasPendentes=
            Array.isArray(
                dados.temperaturasPendentes
            )
                ? dados.temperaturasPendentes
                : null;

        cicloLoteAtivo=
            dados.cicloLoteAtivo===true;

        primeiroCicloConcluido=
            dados.primeiroCicloConcluido===true;

        if(
            Number.isInteger(
                dados.indicePrimeiroCiclo
            )&&
            dados.indicePrimeiroCiclo>=0&&
            dados.indicePrimeiroCiclo<=municipios.length
        ){

            indicePrimeiroCiclo=
                dados.indicePrimeiroCiclo;

        }else{

            indicePrimeiroCiclo=0;
        }

        if(primeiroCicloConcluido){

            primeiroCiclo=false;
            indicePrimeiroCiclo=municipios.length;
            indiceExpires=0;
            progresso=municipios.length;

            console.log(
                "Primeiro ciclo já foi concluído."
            );

            console.log(
                `${municipios.length}/${municipios.length} municípios processados.`
            );

            console.log(
                "Modo Expires será utilizado."
            );

        }else{

            primeiroCiclo=true;
            indiceExpires=0;
            progresso=indicePrimeiroCiclo;

            console.log(
                "Primeiro ciclo ainda não foi concluído."
            );

            console.log(
                `Continuando exatamente em ${indicePrimeiroCiclo+1}/${municipios.length}`
            );
        }

        /*
        Se havia um lote pendente salvo, continuamos
        exatamente nele após reiniciar o servidor.
        */

        if(
            cicloLoteAtivo&&
            !Array.isArray(temperaturasPendentes)
        ){

            temperaturasPendentes=
                temperaturas.map(
                    registro=>({...registro})
                );
        }

        console.log(
            `Dados recuperados: ${temperaturas.length} cidades`
        );

        if(
            Array.isArray(
                temperaturasPendentes
            )
        ){

            console.log(
                `Lote pendente recuperado: ${temperaturasPendentes.length} cidades`
            );
        }

        console.log(
            `PID do servidor: ${process.pid}`
        );

    }catch(erro){

        console.error(
            "Erro ao carregar dados:",
            erro.message
        );

        temperaturas=[];
        ultimaAtualizacao=0;
        proximaTentativa=0;

        primeiroCiclo=true;
        primeiroCicloConcluido=false;
        indicePrimeiroCiclo=0;

        indiceExpires=0;
        progresso=0;

        temperaturasPendentes=null;
        cicloLoteAtivo=false;

        salvarDados();
    }
}


// ============================================================
// ESPERAR
// ============================================================

function esperar(ms){

    return new Promise(
        resolve =>
            setTimeout(
                resolve,
                ms
            )
    );
}


// ============================================================
// EXPIRES
// ============================================================

function obterExpires(resposta){

    const expiresHeader=
        resposta.headers.get("expires");

    if(expiresHeader){

        const timestamp=
            Date.parse(expiresHeader);

        if(Number.isFinite(timestamp)){
            return timestamp;
        }
    }

    return Date.now()+
        30*60*1000;
}


// ============================================================
// CONSULTAR MET NORWAY
// ============================================================

async function consultarCidade(cidade){

    const latitude=
        Number(cidade.latitude);

    const longitude=
        Number(cidade.longitude);

    if(
        !Number.isFinite(latitude)||
        !Number.isFinite(longitude)
    ){

        throw new Error(
            "Latitude/longitude inválida."
        );
    }

    const url=
        "https://api.met.no/weatherapi/locationforecast/2.0/compact"+
        `?lat=${latitude.toFixed(4)}`+
        `&lon=${longitude.toFixed(4)}`;

    const controller=
        new AbortController();

    const timeout=
        setTimeout(
            ()=>controller.abort(),
            30000
        );

    try{

        const resposta=
            await fetch(
                url,
                {
                    method:"GET",

                    headers:{
                        "User-Agent":
                            USER_AGENT
                    },

                    signal:
                        controller.signal
                }
            );

        if(resposta.status===429){

            throw new Error(
                "HTTP 429 - limite de requisições."
            );
        }

        if(resposta.status===403){

            throw new Error(
                "HTTP 403 - acesso negado."
            );
        }

        if(!resposta.ok){

            throw new Error(
                `HTTP ${resposta.status}`
            );
        }

        const dados=
            await resposta.json();

        const serie=
            dados?.properties?.timeseries;

        if(!Array.isArray(serie)||serie.length===0){
            throw new Error("Previsão horária não encontrada.");
        }

        // Escolhe explicitamente o registro temporal mais próximo de agora,
        // em vez de depender da posição [0] na resposta da API.
        const agora=Date.now();
        let registroMaisProximo=null;
        let menorDiferenca=Infinity;

        for(const registro of serie){
            const instante=Date.parse(registro?.time);
            const valor=registro?.data?.instant?.details?.air_temperature;

            if(!Number.isFinite(instante)||!Number.isFinite(Number(valor))){
                continue;
            }

            const diferenca=Math.abs(instante-agora);
            if(diferenca<menorDiferenca){
                menorDiferenca=diferenca;
                registroMaisProximo=registro;
            }
        }

        const temperatura=
            registroMaisProximo?.data?.instant?.details?.air_temperature;

        if(!registroMaisProximo||!Number.isFinite(Number(temperatura))){
            throw new Error("Temperatura não encontrada na previsão.");
        }

        const expires=obterExpires(resposta);

        return{
            temperatura:Number(temperatura),
            forecastTime:registroMaisProximo.time,
            fetchedAt:Date.now(),
            expires:expires
        };

    }finally{

        clearTimeout(
            timeout
        );
    }
}


// ============================================================
// ATUALIZAR UMA CIDADE
// ============================================================

async function atualizarCidade(
    cidade,
    indice
){

    const resultado=
        await consultarCidade(
            cidade
        );

    let expires=
        Number(
            resultado.expires
        );

    const minimoExpires=
        Date.now()+
        EXPIRES_MINIMO;

    if(
        !Number.isFinite(expires)||
        expires<minimoExpires
    ){

        expires=
            minimoExpires;
    }

    const registro={
        codigo:
            String(
                cidade.codigo_ibge
            ),

        nome:
            cidade.nome_municipio,

        estado:
            cidade.estado,

        temperatura:
            resultado.temperatura,

        forecastTime:
            resultado.forecastTime,

        fetchedAt:
            resultado.fetchedAt,

        expires:
            expires,

        lastModified:
            null
    };

    /*
    IMPORTANTE:

    Durante um ciclo, escreve SOMENTE no lote pendente.

    temperaturas continua intacto.

    Portanto a API continua mostrando o lote antigo.
    */

    const destino=
        cicloLoteAtivo&&
        Array.isArray(
            temperaturasPendentes
        )
            ? temperaturasPendentes
            : temperaturas;

    const indiceExistente=
        destino.findIndex(
            item =>
                String(item.codigo)===
                String(cidade.codigo_ibge)
        );

    if(indiceExistente>=0){

        destino[indiceExistente]=
            registro;

    }else{

        destino.push(
            registro
        );
    }

    // Não altera o lote publicado cidade por cidade.
    // As alterações ficam no lote pendente até o fim da varredura.

    console.log(
        `[PID ${process.pid}] [${indice+1}/${municipios.length}] ${cidade.nome_municipio} - ${cidade.estado}... OK - ${resultado.temperatura} C`
    );

    return resultado;
}


// ============================================================
// CRIAR NOVO LOTE
// ============================================================

function criarLotePendente(){

    temperaturasPendentes=
        temperaturas.map(
            registro=>({
                ...registro
            })
        );

    cicloLoteAtivo=true;
}


// ============================================================
// PUBLICAR LOTE
// ============================================================

function publicarLote(){

    if(
        !Array.isArray(
            temperaturasPendentes
        )
    ){

        throw new Error(
            "Não existe lote pendente para publicar."
        );
    }

    /*
    ESTA É A ÚNICA TROCA.

    Antes:
        temperaturas mudava a cada cidade.

    Agora:
        todas as cidades ficam no lote pendente
        e somente aqui entram no lote publicado.
    */

    temperaturas=
        temperaturasPendentes;

    temperaturasPendentes=null;

    cicloLoteAtivo=false;

    ultimaAtualizacao=
        Date.now();

    proximaTentativa=0;

    salvarDados();
}


// ============================================================
// PRIMEIRO CICLO
// ============================================================

async function executarPrimeiroCiclo(){

    console.log(
        "==========================================="
    );

    console.log(
        `[PID ${process.pid}] PRIMEIRO CICLO`
    );

    console.log(
        `Iniciando em ${indicePrimeiroCiclo+1}/${municipios.length}`
    );

    console.log(
        "==========================================="
    );

    /*
    Se não existe lote pendente, começa com uma cópia
    do lote que atualmente está publicado.

    Assim o site continua mostrando o lote anterior.
    */

    if(
        !cicloLoteAtivo||
        !Array.isArray(
            temperaturasPendentes
        )
    ){

        criarLotePendente();

        salvarDados();
    }

    while(
        indicePrimeiroCiclo<
        municipios.length
    ){

        const indiceAtual=
            indicePrimeiroCiclo;

        const cidade=
            municipios[
                indiceAtual
            ];

        try{

            await atualizarCidade(
                cidade,
                indiceAtual
            );

            indicePrimeiroCiclo=
                indiceAtual+1;

            progresso=
                indicePrimeiroCiclo;

            proximaTentativa=0;

            salvarDados();

            if(
                indicePrimeiroCiclo<
                municipios.length
            ){

                console.log(
                    `[PID ${process.pid}] Próximo: ${indicePrimeiroCiclo+1}/${municipios.length}`
                );
            }

            /*
            SÓ AQUI, depois de consultar 5570/5570,
            o lote inteiro é publicado.
            */

            if(
                indicePrimeiroCiclo>=
                municipios.length
            ){

                publicarLote();

                primeiroCicloConcluido=
                    true;

                primeiroCiclo=
                    false;

                progresso=
                    municipios.length;

                indicePrimeiroCiclo=
                    municipios.length;

                indiceExpires=0;

                salvarDados();

                console.log(
                    "==========================================="
                );

                console.log(
                    `[PID ${process.pid}] PRIMEIRO CICLO CONCLUÍDO`
                );

                console.log(
                    `[PID ${process.pid}] ${municipios.length}/${municipios.length}`
                );

                console.log(
                    `[PID ${process.pid}] NOVO LOTE PUBLICADO`
                );

                console.log(
                    `[PID ${process.pid}] Modo Expires ativado.`
                );

                console.log(
                    "==========================================="
                );

                return;
            }

            await esperar(
                INTERVALO_ENTRE_CONSULTAS
            );

        }catch(erro){

            console.error(
                `[PID ${process.pid}] [${indiceAtual+1}/${municipios.length}] ${cidade.nome_municipio} - ${cidade.estado}... ERRO - ${erro.message}`
            );

            /*
            NÃO avançamos o índice.

            A mesma cidade será tentada novamente.
            */

            indicePrimeiroCiclo=
                indiceAtual;

            progresso=
                indiceAtual;

            proximaTentativa=
                Date.now()+
                (
                    erro.message.includes("429")
                        ? INTERVALO_429
                        : INTERVALO_ERRO
                );

            salvarDados();

            console.log(
                `[PID ${process.pid}] Continuará em ${indiceAtual+1}/${municipios.length}`
            );

            if(
                erro.message.includes("429")
            ){

                console.log(
                    `[PID ${process.pid}] HTTP 429. Aguardando 60 segundos...`
                );

                await esperar(
                    INTERVALO_429
                );

            }else{

                await esperar(
                    INTERVALO_ERRO
                );
            }
        }
    }
}


// ============================================================
// MODO EXPIRES
// ============================================================

async function executarModoExpires(){

    console.log(
        "==========================================="
    );

    console.log(
        `[PID ${process.pid}] MODO EXPIRES`
    );

    console.log(
        "Primeiro ciclo concluído."
    );

    console.log(
        "Percorrendo municípios em ordem: 1 -> 5570 -> 1"
    );

    console.log(
        "==========================================="
    );

    /*
    Começa um novo lote baseado no último lote publicado.

    O site continua vendo temperaturas.
    */

    if(
        !cicloLoteAtivo||
        !Array.isArray(
            temperaturasPendentes
        )
    ){

        criarLotePendente();

        salvarDados();
    }

    while(true){

        const indice=
            indiceExpires;

        const cidade=
            municipios[
                indice
            ];

        /*
        IMPORTANTE:

        A validade é verificada no lote pendente.

        Assim a cidade atualizada continua com o novo
        expires dentro do lote que está sendo montado.
        */

        const registro=
            encontrarRegistro(
                cidade.codigo_ibge,
                temperaturasPendentes
            );

        const agora=
            Date.now();

        let deveAtualizar=false;

        if(!registro){

            deveAtualizar=true;

        }else{

            const expires=
                Number(
                    registro.expires
                );

            if(
                !Number.isFinite(expires)||
                expires<=agora
            ){

                deveAtualizar=true;
            }
        }

        if(deveAtualizar){

            console.log(
                `[PID ${process.pid}] Município expirado encontrado: ${cidade.nome_municipio} - ${cidade.estado}`
            );

            try{

                await atualizarCidade(
                    cidade,
                    indice
                );

                salvarDados();

            }catch(erro){

                console.error(
                    `[PID ${process.pid}] [${indice+1}/${municipios.length}] ${cidade.nome_municipio} - ${cidade.estado}... ERRO - ${erro.message}`
                );

                proximaTentativa=
                    Date.now()+
                    (
                        erro.message.includes("429")
                            ? INTERVALO_429
                            : INTERVALO_ERRO
                    );

                salvarDados();

                if(
                    erro.message.includes("429")
                ){

                    console.error(
                        `[PID ${process.pid}] HTTP 429. Aguardando 60 segundos.`
                    );

                    await esperar(
                        INTERVALO_429
                    );

                }else{

                    await esperar(
                        INTERVALO_ERRO
                    );
                }

                /*
                Não incrementa indiceExpires.

                Portanto a mesma cidade será tentada novamente.
                */

                continue;
            }
        }

        /*
        Cidade concluída.
        */

        indiceExpires=
            indiceExpires+1;

        /*
        Chegou ao final dos 5570.

        Agora publica TUDO DE UMA VEZ.
        */

        if(
            indiceExpires>=
            municipios.length
        ){

            /*
            Publica o lote inteiro.
            */

            publicarLote();

            /*
            Depois da publicação, cria imediatamente
            o próximo lote baseado no novo estado.
            */

            criarLotePendente();

            indiceExpires=0;

            salvarDados();

            console.log(
                "==========================================="
            );

            console.log(
                `[PID ${process.pid}] CICLO EXPIRES CONCLUÍDO`
            );

            console.log(
                `[PID ${process.pid}] ${municipios.length}/${municipios.length}`
            );

            console.log(
                `[PID ${process.pid}] NOVO LOTE PUBLICADO`
            );

            console.log(
                `[PID ${process.pid}] O site recebeu as temperaturas atualizadas de uma vez.`
            );

            console.log(
                `[PID ${process.pid}] Próximo ciclo: 1/${municipios.length}.`
            );

            console.log(
                "==========================================="
            );
        }

        await esperar(
            INTERVALO_ENTRE_CONSULTAS
        );
    }
}


// ============================================================
// ATUALIZAR TEMPERATURAS
// ============================================================

async function atualizarTemperaturas(){

    if(atualizando){

        console.log(
            `[PID ${process.pid}] Atualização já está em andamento.`
        );

        return;
    }

    atualizando=true;

    try{

        console.log(
            "==========================================="
        );

        console.log(
            `[PID ${process.pid}] ESTADO`
        );

        console.log(
            `Primeiro ciclo: ${primeiroCiclo}`
        );

        console.log(
            `Primeiro ciclo concluído: ${primeiroCicloConcluido}`
        );

        console.log(
            `Índice primeiro ciclo: ${indicePrimeiroCiclo}`
        );

        console.log(
            `Índice Expires: ${indiceExpires}`
        );

        console.log(
            `Progresso: ${progresso}/${municipios.length}`
        );

        console.log(
            `Lote pendente: ${
                Array.isArray(temperaturasPendentes)
                    ? temperaturasPendentes.length
                    : 0
            }/${municipios.length}`
        );

        console.log(
            "==========================================="
        );

        if(!primeiroCicloConcluido){

            primeiroCiclo=true;

            await executarPrimeiroCiclo();

        }else{

            primeiroCiclo=false;

            await executarModoExpires();
        }

    }catch(erro){

        console.error(
            `[PID ${process.pid}] Erro geral:`,
            erro
        );

    }finally{

        atualizando=false;
    }
}


// ============================================================
// API
// ============================================================

// Diagnóstico de uma cidade: compara o valor salvo com uma consulta nova,
// sem modificar temperaturas.json. Ex.: /api/teste-temperatura?cidade=Conceição%20do%20Tocantins
app.get(
    "/api/teste-temperatura",
    async (req,res)=>{
        const nomeSolicitado=String(req.query.cidade||"Conceição do Tocantins");
        const normalizar=valor=>String(valor||"")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g,"")
            .trim()
            .toLocaleLowerCase("pt-BR");

        const cidade=municipios.find(
            item=>normalizar(item.nome_municipio)===normalizar(nomeSolicitado)
                &&(!req.query.estado||normalizar(item.estado)===normalizar(req.query.estado)||normalizar(item.uf)===normalizar(req.query.estado))
        );

        if(!cidade){
            return res.status(404).json({erro:"Município não encontrado.",cidade:nomeSolicitado});
        }

        try{
            const salvo=encontrarRegistro(cidade.codigo_ibge);
            const fresco=await consultarCidade(cidade);

            return res.json({
                cidade:cidade.nome_municipio,
                estado:cidade.estado,
                coordenadas:{latitude:cidade.latitude,longitude:cidade.longitude},
                salvo:salvo?{
                    temperatura:salvo.temperatura,
                    forecastTime:salvo.forecastTime||null,
                    fetchedAt:salvo.fetchedAt||null,
                    expires:salvo.expires||null
                }:null,
                consultaNova:{
                    temperatura:fresco.temperatura,
                    forecastTime:fresco.forecastTime,
                    fetchedAt:fresco.fetchedAt,
                    expires:fresco.expires
                },
                diferenca:salvo&&Number.isFinite(Number(salvo.temperatura))
                    ?Number((fresco.temperatura-Number(salvo.temperatura)).toFixed(1))
                    :null,
                observacao:"Consulta de diagnóstico: não altera os dados salvos."
            });
        }catch(erro){
            return res.status(502).json({erro:"Falha ao consultar o MET Norway.",detalhe:erro.message});
        }
    }
);


app.get(
    "/api/temperaturas",
    (req,res)=>{

        /*
        ATENÇÃO:

        Aqui continua sendo retornado SOMENTE
        "temperaturas".

        "temperaturasPendentes" nunca é enviada
        para o site como temperaturas atuais.
        */

        res.json({

            temperaturas:
                temperaturas,

            ultimaAtualizacao:
                ultimaAtualizacao,

            proximaTentativa:
                proximaTentativa,

            progresso:
                progresso,

            total:
                municipios.length,

            primeiroCiclo:
                primeiroCiclo,

            primeiroCicloConcluido:
                primeiroCicloConcluido,

            indicePrimeiroCiclo:
                indicePrimeiroCiclo,

            indiceExpires:
                indiceExpires,

            cicloLoteAtivo:
                cicloLoteAtivo,

            lotePendente:
                Array.isArray(
                    temperaturasPendentes
                )
                    ? temperaturasPendentes.length
                    : 0,

            atualizando:
                atualizando,

            pid:
                process.pid
        });
    }
);


// ============================================================
// ARQUIVOS DO SITE
// ============================================================

app.use(
    express.static(
        __dirname
    )
);


// ============================================================
// LOCK
// ============================================================

if(!criarLockServidor()){

    process.exit(1);
}


// ============================================================
// CARREGAR DADOS
// ============================================================

carregarDados();


// ============================================================
// ENCERRAMENTO
// ============================================================

process.on(
    "SIGINT",
    ()=>{

        console.log(
            "\nEncerrando servidor..."
        );

        /*
        Salva o estado antes de sair.

        Isso permite continuar o lote pendente
        depois que o servidor for iniciado novamente.
        */

        salvarDados();

        removerLockServidor();

        process.exit(0);
    }
);


process.on(
    "SIGTERM",
    ()=>{

        console.log(
            "\nEncerrando servidor..."
        );

        salvarDados();

        removerLockServidor();

        process.exit(0);
    }
);


process.on(
    "exit",
    ()=>{

        removerLockServidor();
    }
);


process.on(
    "uncaughtException",
    erro=>{

        console.error(
            "UNCAUGHT EXCEPTION:",
            erro
        );

        try{
            salvarDados();
        }catch(_){}

        removerLockServidor();

        process.exit(1);
    }
);


process.on(
    "unhandledRejection",
    erro=>{

        console.error(
            "UNHANDLED REJECTION:",
            erro
        );
    }
);


// ============================================================
// SERVIDOR
// ============================================================

app.listen(
    PORT,
    ()=>{

        console.log(
            "==========================================="
        );

        console.log(
            `Servidor rodando em http://localhost:${PORT}`
        );

        console.log(
            `PID: ${process.pid}`
        );

        console.log(
            `Municípios: ${municipios.length}`
        );

        console.log(
            `Primeiro ciclo: ${primeiroCiclo}`
        );

        console.log(
            `Primeiro ciclo concluído: ${primeiroCicloConcluido}`
        );

        console.log(
            `Próximo município primeiro ciclo: ${
                Math.min(
                    indicePrimeiroCiclo+1,
                    municipios.length
                )
            }/${municipios.length}`
        );

        console.log(
            `Próximo município Expires: ${
                indiceExpires+1
            }/${municipios.length}`
        );

        console.log(
            `Lote pendente: ${
                Array.isArray(temperaturasPendentes)
                    ? temperaturasPendentes.length
                    : 0
            }/${municipios.length}`
        );

        console.log(
            "==========================================="
        );

        atualizarTemperaturas();
    }
);