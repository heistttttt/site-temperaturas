# Site de Temperaturas — Railway

## Deploy
1. Envie estes arquivos para um repositório GitHub.
2. No Railway, crie um projeto a partir do repositório.
3. O comando de inicialização é `npm start`.
4. Crie um Volume no Railway e monte em `/data`.
5. Crie a variável de ambiente `DATA_DIR=/data`.
6. Gere um domínio público no serviço.

O servidor usa automaticamente `process.env.PORT`.
As temperaturas são persistidas no volume em `/data/temperaturas.json`.
