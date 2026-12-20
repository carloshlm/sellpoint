# snippet: parámetros TLS comunes a todo server block :443 ssl.
# El vhost que incluye este snippet sigue siendo dueño de sus propios
# ssl_certificate / ssl_certificate_key (uno por dominio, D3 del proposal).
#
# Uso: include /etc/nginx/snippets/ssl-params.inc;  dentro de un server{} :443
#
# La lista del intercambio de claves (poscuántico) NO va aquí: nginx la toma
# del servidor por omisión, que no incluye este snippet. Está en el nivel http,
# en conf.d/03-tls-groups.conf.

ssl_protocols TLSv1.2 TLSv1.3;
# F10-SEC2-25: para TLS 1.2, solo intercambio de claves efímero (ECDHE) con
# cifrado autenticado (AES-GCM o ChaCha20-Poly1305), la lista «intermedia» de
# Mozilla sin las DHE (no hay parámetros DH). Antes era `HIGH:!aNULL:!MD5`,
# que todavía aceptaba suites CBC con SHA-1 y sin secreto hacia adelante.
# TLS 1.3 no usa esta lista: sus suites ya son todas modernas.
ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305;
# Con una lista donde todas son fuertes, que el cliente elija: un celular sin
# AES por hardware prefiere ChaCha20 (recomendación de Mozilla).
ssl_prefer_server_ciphers off;
ssl_session_cache shared:SSL:10m;
