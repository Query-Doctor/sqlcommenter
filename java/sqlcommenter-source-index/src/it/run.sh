#!/bin/sh
# Builds the shop app with the source index, runs it from its build directory, from a class path
# of jars, with java -jar, and from a jar built without the index, and checks the `file` tag
# Postgres stored each time. Needs SQLCOMMENTER_PG (user:password@host:port/db) and must run
# inside the repository checkout, since the index paths start at the directory holding .git.
set -eu

it=$(cd "$(dirname "$0")" && pwd)
java_dir=$(cd "$it/../../.." && pwd)
shop=$it/shop
source=src/main/java/com/acme/shop/OrderService.java
relative=java/sqlcommenter-source-index/src/it/shop/$source
hibernate_line=$(grep -n 'em.find' "$shop/$source" | cut -d: -f1)
mybatis_line=$(grep -n 'countByStatus' "$shop/$source" | cut -d: -f1)

for module in sqlcommenter-source-index sqlcommenter-hibernate sqlcommenter-mybatis; do
  (cd "$java_dir/$module" && mvn -B -q install -DskipTests)
done

failed=0
# expect LABEL OUTPUT LINE: OUTPUT must contain LINE exactly.
expect() {
  if printf '%s\n' "$2" | grep -Fqx -- "$3"; then
    echo "ok   $1: $3"
  else
    echo "FAIL $1: expected $3"
    failed=1
  fi
}
reject() {
  if printf '%s\n' "$2" | grep -q -- "$3"; then
    echo "FAIL $1: unexpected $3"
    failed=1
  else
    echo "ok   $1: no $3"
  fi
}

# run_shop LABEL JAVA_ARGS...: runs the app, prints what Postgres stored, keeps its output in $out.
# The app's log goes to a file, shown only when the app fails.
run_shop() {
  label=$1
  shift
  if ! out=$(java "$@" 2>"$shop/target/$label.log"); then
    printf '%s\n' "$out"
    cat "$shop/target/$label.log"
    echo "FAIL $label: the app exited with an error"
    exit 1
  fi
  printf '%s\n' "$out" | grep '^stored: '
}

cd "$shop"
mvn -B -q clean package

run_shop build-directory -cp "target/classes:target/lib/*" com.acme.shop.ShopApp
expect "build directory" "$out" "hibernate file=$shop/$source:$hibernate_line"
expect "build directory" "$out" "mybatis file=$shop/$source:$mybatis_line"

run_shop class-path -cp "target/shop-1.0.jar:target/lib/*" com.acme.shop.ShopApp
expect "class path of jars" "$out" "hibernate file=$relative:$hibernate_line"
expect "class path of jars" "$out" "mybatis file=$relative:$mybatis_line"

run_shop java-jar -jar target/shop-1.0-boot.jar
expect "java -jar" "$out" "hibernate file=$relative:$hibernate_line"
expect "java -jar" "$out" "mybatis file=$relative:$mybatis_line"

mvn -B -q clean package -Dsqlcommenter.sourceIndex.skip=true
run_shop no-index -cp "target/shop-1.0.jar:target/lib/*" com.acme.shop.ShopApp
reject "jar without the index" "$out" " file="
expect "jar without the index" "$out" "hibernate func_name=OrderService.findCustomer"
expect "jar without the index" "$out" "mybatis func_name=OrderService.countOpenPurchases"

exit $failed
