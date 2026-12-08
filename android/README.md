# PDV Master para Android

Aplicativo Android 8.0 ou superior. A tela do PDV abre dentro do aplicativo, com os mesmos usuários e permissões da API existente. O app guarda o endereço escolhido. A senha é informada na tela de login do PDV.

## Acessar por Wi-Fi ou internet

Configure um endereço HTTPS confiável para o frontend e para a API no mesmo domínio. O frontend de produção do projeto já encaminha `/api` ao backend. Informe o endereço completo na tela **Servidor** do Android. Use o endereço da aplicação PDV, pois o endereço do Supabase é apenas o banco.

## Testar no computador atual por USB

Com o PDV ativo nas portas 3000 e 3001, use um celular com depuração USB habilitada e o [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools) no computador. Autorize o computador no celular e execute:

```powershell
adb devices
adb reverse tcp:3000 tcp:3000
adb reverse tcp:3001 tcp:3001
adb install -r dist/PDV-Master-Android.apk
```

No aplicativo, informe `http://localhost:3000`. Esse endereço funciona no celular enquanto o encaminhamento USB estiver ativo. Para voltar a usar o aparelho fora do USB, configure o endereço HTTPS do PDV.

## Gerar o APK

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File android/Empacotar.ps1
```

O build usa Docker com as ferramentas do Android SDK. O APK sai em `dist/PDV-Master-Android.apk`. Proteja e guarde `android/.signing` fora do Git. A mesma chave é necessária para instalar versões futuras como atualização.

O aplicativo abre a interface web existente. A integração com impressora Android e seleção de arquivos pelo WebView não fazem parte deste pacote.
