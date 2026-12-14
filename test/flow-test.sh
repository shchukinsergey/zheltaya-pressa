#!/bin/bash
# Полный прогон жизненного цикла «Жёлтой прессы» через API.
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
  r=$(post "u$i" /api/register "{\"name\":\"Игрок $i\",\"login\":\"user$i\",\"password\":\"pass$i-X\",\"facts\":[\"Факт номер один про игрока $i: путешествие без денег\"],\"adminCode\":\"\"}")
  check "user$i register" '"ok":true' "$r"
done

echo "=== 2. Валидация регистрации ==="
r=$(post u9 /api/register '{"name":"X","login":"bad","password":"123","facts":["Нормальный факт о себе"]}')
check "короткий пароль отклонён" 'минимум 6' "$r"
r=$(post u9 /api/register '{"name":"Дубль","login":"user1","password":"123456","facts":["Другой нормальный факт"]}')
check "дубль логина отклонён" 'занят' "$r"
r=$(post u9 /api/register '{"name":"Без фактов","login":"user9","password":"123456","facts":[]}')
check "пустые факты отклонены" 'факт' "$r"
r=$(post u9 /api/register '{"name":"Пароль в факте","login":"user9","password":"Путешествие 77","facts":["Путешествие 77 без денег хитрое"]}')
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
r=$(post u2 /api/me/facts '{"facts":["а"]}')
check "слишком короткий факт отклонён" '5–400' "$r"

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

echo "=== 6. После жеребьёвки: регистрация и правка закрыты ==="
r=$(post u9 /api/register '{"name":"Опоздавший","login":"late","password":"123456","facts":["Опоздал к жеребьевке"]}')
check "регистрация закрыта" 'закрыт' "$r"
r=$(post u1 /api/me/facts '{"facts":["Попытка переписать факт после жеребьёвки"]}')
check "правка фактов закрыта" 'разошлись по конвертам' "$r"
r=$(post org /api/admin/draw '{}')
check "повторная жеребьёвка запрещена" 'уже проведена' "$r"

echo "=== 7. Конверты: свойства жеребьёвки ==="
VICTIMS_FILE="$TMPDIR/zhp-victims.txt"
: > "$VICTIMS_FILE"
for j in org u1 u2 u3 u4 u5; do
  st=$(get "$j" /api/state)
  env=$(echo "$st" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["envelope"]["victimName"] if d.get("envelope") else "NONE")')
  echo "  $j → жертва: $env"
  echo "$env" >> "$VICTIMS_FILE"
done
dup=$(sort "$VICTIMS_FILE" | uniq -d | tr -d '\n')
check "жертвы не повторяются" '^$' "$dup"
cnt=$(sort -u "$VICTIMS_FILE" | grep -c .)
check "6 разных жертв" '^6$' "$cnt"
self=$(get u1 /api/state | python3 -c 'import json,sys; d=json.load(sys.stdin); print("BAD" if d["envelope"]["victimName"]==d["me"]["name"] else "OK")')
check "u1 не сам себе жертва" 'OK' "$self"
st=$(get u1 /api/state)
check "u1 не видит расследования до планёрки" '"investigations":null' "$st"
check "конверт u1 содержит факты жертвы" '"facts"' "$st"
storg=$(get org /api/state)
check "штаб видит всех 6 участников" '"participantsCount":6' "$storg"
check "в конверте u1 не видно, кто расследует его самого" '"victimId"' "$st"

echo "=== 8. Голосование ==="
r=$(post u1 /api/ballot '{"plausible":"x","funny":"y","paranoia":"z"}')
check "до открытия голосовать нельзя" 'не идёт' "$r"
r=$(post org /api/admin/phase '{"phase":"results"}')
check "preparation→results напрямую нельзя" 'невозможен' "$r"
r=$(post org /api/admin/phase '{"phase":"voting"}')
check "голосование открыто" '"ok":true' "$r"
r=$(post u1 /api/ballot '{"plausible":"user-???","funny":"x","paranoia":"y"}')
check "мусорный бюллетень отклонён" 'другого участника' "$r"
IDS=$(get u1 /api/state | python3 -c 'import json,sys; d=json.load(sys.stdin); print(" ".join(i["editorId"] for i in d["investigations"]))')
echo "  участники: $IDS"
# голосуют u1..u5 (org не голосует): ids[0]=org, ids[n]=user$n
python3 - "$IDS" <<'PYEOF' > "$TMPDIR/zhp-ids.txt"
import sys
ids = sys.argv[1].split()
for n in range(1, 6):
    me = ids[n] if n < len(ids) else ids[0]
    others = [v for v in ids if v != me]
    print(f"{n}|{others[0]}|{others[1 % len(others)]}|{others[2 % len(others)]}")
PYEOF
while IFS='|' read -r n a b c; do
  r=$(post "u$n" /api/ballot "{\"plausible\":\"$a\",\"funny\":\"$b\",\"paranoia\":\"$c\"}")
  check "u$n голосует" '"ok":true' "$r"
done < "$TMPDIR/zhp-ids.txt"
# переголосование разрешено (u3 = ids[3], голосует за других)
revote=$(python3 -c 'import sys,json; ids=sys.argv[1].split(); print(json.dumps({"plausible": ids[0], "funny": ids[1], "paranoia": ids[5]}))' "$IDS")
r=$(post u3 /api/ballot "$revote")
check "u3 переголосовал" '"ok":true' "$r"
# голос за себя запрещён (u2 = ids[2])
selfvote=$(python3 -c 'import sys,json; ids=sys.argv[1].split(); print(json.dumps({"plausible": ids[2], "funny": ids[2], "paranoia": ids[2]}))' "$IDS")
r=$(post u2 /api/ballot "$selfvote")
check "голосовать за себя нельзя" 'другого участника' "$r"
st=$(get org /api/state)
check "счётчик голосов = 5" '"votedCount":5' "$st"
st=$(get u5 /api/state)
check "порядок выступлений публичен на планёрке" '"order"' "$st"

echo "=== 9. Итоги ==="
r=$(post u1 /api/admin/phase '{"phase":"results"}')
check "не-админ не закроет урну" 'организатора' "$r"
r=$(post org /api/admin/phase '{"phase":"results"}')
check "закрытие урны" '"ok":true' "$r"
st=$(get u9 /api/state)
check "итоги видны" '"results"' "$st"
win=$(echo "$st" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(len(d["results"]["perNomination"]), len([n for n in d["results"]["perNomination"] if n["winners"]]))')
check "3 номинации с победителями" '^3 3$' "$win"
r=$(post u2 /api/ballot "$revote")
check "после закрытия голосовать нельзя" 'не идёт' "$r"
r=$(post org /api/admin/phase '{"phase":"voting"}')
check "переоткрытие голосования" '"ok":true' "$r"
r=$(post org /api/admin/phase '{"phase":"results"}')
check "повторное закрытие" '"ok":true' "$r"

echo ""
echo "=========================================="
echo "ИТОГО: PASS=$PASS FAIL=$FAIL"
