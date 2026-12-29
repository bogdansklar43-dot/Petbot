# Питомец на двоих

1. supabase.com → New project. Сохраните пароль базы.
2. GitHub → новый **публичный** репозиторий → загрузите всё содержимое этой папки (вместе с `.github`).
3. Settings → Pages → Source: **GitHub Actions**.
4. Settings → Secrets and variables → Actions → New repository secret:
   - `SUPABASE_ACCESS_TOKEN` — supabase.com → Account → Access Tokens
   - `SUPABASE_PROJECT_REF` — код из адреса проекта (supabase.com/dashboard/project/**код**)
   - `SUPABASE_DB_PASSWORD` — пароль базы
   - `BOT_TOKEN` — от @BotFather
5. Actions → deploy → Run workflow. Зелёная галочка — готово, напишите боту /start.

Токены вписывайте только в Secrets, не в файлы.
