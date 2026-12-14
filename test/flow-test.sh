#!/bin/bash
# Полный прогон жизненного цикла «Жёлтой прессы» через API (2 факта, живой эфир, звёздочки 1–5).
BASE="${ZHP_BASE:-http://127.0.0.1:3459}"
J="$TMPDIR/zhp-jars"
rm -rf "$J"; mkdir -p "$J"
PASS=0; FAIL=0

post() { # post <jar> <path> <json>
  curl -s -b "$J/$1" -c "$J/$1" -H 'Content-Type: application/json' -d "$3" "$BASE$2"
}
get() { # get <jar> <path>
  curl -s -b "$J/$1" -c "$J/$1" "$BASE$2"
}
check() { # check <name> <expected-substr> <actual>
  if echo "$3" | grep -q "$2"; then PASS=$((PASS+1)); echo "PASS: $1"
  else FAIL=$((FAIL+1)); echo "FAIL: $1 — ожидал [$2], получил: $3"; fi
}

echo "=== 1. Регистрация (5 участников + организатор) ==="
r=$(post org /api/register '{"name":"Организатор О.","login":"org","password":"parol123","facts":["Меня никто не видел в офисе в пятницу","Купил аквариум с крабами на Авито"],"adminCode":"ny2026"}')
check "org register" '"ok":true' "$r"
for i in 1 2 3 4 5; do
  r=$(post "u$i" /api/register "{\"name\":\"Игрок $i\",\"login\":\"user$i\",\"password\":\"pass$i-X\",\"facts\":[\"Факт первый про игрока $i: путешествие без денег\",\"Факт второй про игрока $i: купил странный стул\"],\"adminCode\":\"\"}")
  check "user$i register" '"ok":true' "$r"
done

echo "=== 2. Валидация регистрации ==="
r=$(post u9 /api/register '{"name":"X","login":"bad","password":"123","facts":["Нормальный факт первый","Нормальный факт второй"]}')
check "короткий пароль отклонён" 'минимум 6' "$r"
r=$(post u9 /api/register '{"name":"Дубль","login":"user1","password":"123456","facts":["Другой нормальный факт","И ещё один нормальный факт"]}')
check "дубль логина отклонён" 'занят' "$r"
r=$(post u9 /api/register '{"name":"Один факт","login":"user9","password":"123456","facts":["Только один факт о себе"]}')
check "один факт отклонён" '2 факта' "$r"
r=$(post u9 /api/register '{"name":"Пароль в факте","login":"user9","password":"Путешествие 77","facts":["Путешествие 77 без денег хитрое","Второй нормальный факт о себе"]}')
check "пароль внутри факта отклонён" 'не должен повторять' "$r"

echo "=== 3. Логин / свои факты ==="
r=$(post u9 /api/login '{"login":"USER1","password":"pass1-X"}')
check "логин без учёта регистра" '"ok":true' "$r"
r=$(post u1 /api/login '{"login":"user1","password":"wrong"}')
check "неверный пароль отклонён" 'Неверный логин' "$r"
r=$(post u1 /api/login '{"login":"user1","password":"pass1-X"}')
check "верный логин" '"ok":true' "$r"
r=$(post u1 /api/me/facts '{"facts":["Обновлённый факт про поездку в Лапландию","Второй факт: коллекционирую снеговиков"]}')
check "правка своих фактов" '"ok":true' "$r"
r=$(post u2 /api/me/facts '{"facts":["только один факт здесь"]}')
check "1 факт при правке отклонён" '2 факта' "$r"

echo "=== 4. Не-админ не может в штаб ==="
r=$(post u1 /api/admin/draw '{}')
check "draw не-админом запрещён" 'организатора' "$r"

echo "=== 5. Админ: дата + порядок + жеребьёвка ==="
r=$(post org /api/admin/event-date '{"date":"2026-12-24T15:00:00.000Z"}')
check "дата сохранена" '"ok":true' "$r"
r=$(post org /api/admin/order '{}')
check "порядок выступлений сгенерирован" '"ok":true' "$r"
r=$(post org /api/admin/draw '{}')
check "жеребьёвка" '"ok":true' "$r"

echo "=== 6. После жеребьёвки ==="
r=$(post u9 /api/register '{"name":"Опоздавший","login":"late","password":"123456","facts":["Опоздал к жеребьёвке","И ещё один факт про себя"]}')
check "регистрация закрыта" 'закрыт' "$r"
r=$(post u1 /api/me/facts '{"facts":["Попытка переписать первый факт","Попытка переписать второй факт"]}')
check "правка фактов закрыта" 'разошлись по конвертам' "$r"
r=$(post org /api/admin/draw '{}')
check "повторная жеребьёвка запрещена" 'уже проведена' "$r"

echo "=== 7. Живой эфир и звёздочки ==="
r=$(post org /api/admin/phase '{"phase":"results"}')
check "preparation→results напрямую нельзя" 'невозможен' "$r"
r=$(post org /api/admin/phase '{"phase":"show"}')
check "запуск выступлений" '"ok":true' "$r"

st=$(get org /api/state)
cur_id=$(echo "$st" | python3 -c 'import json,sys; print(json.load(sys.stdin)["show"]["current"]["editorId"])')
r=$(post org /api/rate "{\"editorId\":\"$cur_id\",\"nom\":\"plausible\",\"stars\":6}")
check "6 звёзд отклонены" 'от 1 до 5' "$r"
for j in org u1 u2 u3 u4 u5; do
  jst=$(get "$j" /api/state)
  my_id=$(echo "$jst" | python3 -c 'import json,sys; print(json.load(sys.stdin)["me"]["id"])')
  if [ "$my_id" = "$cur_id" ]; then
    r=$(post "$j" /api/rate "{\"editorId\":\"$cur_id\",\"nom\":\"plausible\",\"stars\":5}")
    check "$j не может оценить себя" 'нельзя' "$r"
  else
    for nom in plausible funny paranoia; do
      r=$(post "$j" /api/rate "{\"editorId\":\"$cur_id\",\"nom\":\"$nom\",\"stars\":4}")
      check "$j ставит звёзды ($nom)" '"ok":true' "$r"
    done
  fi
done
r=$(post org /api/admin/step '{"dir":"next"}')
check "переключение на следующего" '"currentIdx":1' "$r"

echo "=== 8. Итоги ==="
r=$(post u1 /api/admin/phase '{"phase":"results"}')
check "не-админ не завершит эфир" 'организатора' "$r"
r=$(post org /api/admin/phase '{"phase":"results"}')
check "итоги открыты" '"ok":true' "$r"
st=$(get u1 /api/state)
check "итоги содержат pulitzer" '"pulitzer"' "$st"

echo ""
echo "=========================================="
echo "ИТОГО: PASS=$PASS FAIL=$FAIL"
