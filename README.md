# Launcher

Painel em http://127.0.0.1:4300 que liga os apps locais e mostra o status de cada um.

- **Ligar:** atalho "Apps locais" na área de trabalho (roda `start.vbs`, sem janela de console). Liga os apps com `autostart` e abre o painel. Se o painel já estiver no ar, só abre o navegador.
- **Ligar com o Windows:** interruptor no painel. Cria ou remove `Apps locais.lnk` na pasta Inicializar (`shell:startup`), que roda `start.vbs /silent`: liga tudo sem abrir o navegador.
- **Desligar:** botão "Derrubar tudo" (desliga os apps e o próprio painel).
- **Logs:** `logs/<id>.log`, também no botão "Log" de cada app.

## Adicionar um app

Pelo painel: **+ Adicionar app**, escolha a pasta (ou digite / escolha nas sugestões). O painel detecta comando, porta e variáveis (`package.json`, `server.py`/`app.py`/`main.py`, HTML puro servido com `python -m http.server`); confira e salve. **Editar** em cada card muda ou remove o app.

Ou à mão, em `apps.json`:

```json
{ "id": "meu-app", "name": "Meu App", "description": "…", "cwd": "C:\\caminho", "command": "npm run dev", "port": 5173, "env": { "BROWSER": "none" } }
```

Opcionais: `path` (padrão `/`) e `autostart` (padrão `true`). Use `env` para impedir o app de abrir o navegador sozinho.

Testes: `node --test`
