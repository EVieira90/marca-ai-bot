"""
servidor.py — deixa o Marca Aí no ar a partir deste computador, para demonstração.

Como usar: dê dois cliques em iniciar-demo.bat (ou rode: python servidor.py).
Qualquer celular no MESMO Wi-Fi abre o endereço que aparece na tela.
Pela internet: iniciar-internet.bat (ou: python servidor.py --internet). Usa o túnel
gratuito da Cloudflare (sem conta) e mostra um link https://....trycloudflare.com.
O link muda a cada vez que abrir.
Para fechar, feche a janela (ou Ctrl+C).

Só usa o que já vem com o Python: nada para instalar.
Funciona como o GitHub Pages: um link como /barbearia-do-ze abre a página do cliente.
"""
import http.server
import os
import re
import shutil
import socket
import socketserver
import subprocess
import sys
import threading
import urllib.request

PORTA = 8080
PASTA = os.path.dirname(os.path.abspath(__file__))
# Programa oficial da Cloudflare, baixado só na primeira vez que usar --internet.
CLOUDFLARED_URL = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'


class Pagina(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PASTA, **kwargs)

    def send_head(self):
        caminho = self.translate_path(self.path)
        # Link de barbearia (/barbearia-do-ze): mostra a página do cliente, como o GitHub Pages faz.
        if not os.path.exists(caminho):
            self.path = '/404.html'
        return super().send_head()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')  # sempre a versão mais nova dos arquivos
        super().end_headers()

    def log_message(self, formato, *args):
        pass  # janela limpa


def ip_local():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('8.8.8.8', 80))  # não envia nada; só descobre o IP da rede local
        return s.getsockname()[0]
    except OSError:
        return '127.0.0.1'
    finally:
        s.close()


def cloudflared():
    """Acha o cloudflared (na pasta ou no PATH); se não tiver, baixa na pasta."""
    nome = 'cloudflared.exe' if os.name == 'nt' else 'cloudflared'
    local = os.path.join(PASTA, nome)
    if os.path.exists(local):
        return local
    achado = shutil.which('cloudflared')
    if achado:
        return achado
    if os.name != 'nt':
        sys.exit('Instale o cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/')
    print(' Baixando o cloudflared da Cloudflare (só na primeira vez, ~60 MB)...')
    urllib.request.urlretrieve(CLOUDFLARED_URL, local)
    return local


def abrir_tunel():
    """Liga o túnel e mostra o link público assim que a Cloudflare responder."""
    proc = subprocess.Popen(
        [cloudflared(), 'tunnel', '--no-autoupdate', '--url', f'http://localhost:{PORTA}'],
        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, errors='replace')

    def ler():
        for linha in proc.stderr:
            achou = re.search(r'https://[a-z0-9-]+\.trycloudflare\.com', linha)
            if achou:
                link = achou.group(0)
                print('=' * 60)
                print(' LINK PELA INTERNET (mande para o cliente):')
                print(f'   Cliente:  {link}/SEU-SLUG')
                print(f'   Barbeiro: {link}/barbeiro.html')
                print(f'   Bot:      {link}/simulador.html')
                print(' O link muda toda vez que abrir. Deixe esta janela aberta.')
                print('=' * 60)
    threading.Thread(target=ler, daemon=True).start()
    return proc


if __name__ == '__main__':
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(('0.0.0.0', PORTA), Pagina) as servidor:
        ip = ip_local()
        print('=' * 60)
        print(' Marca Aí rodando neste computador')
        print('=' * 60)
        print(f' No celular (mesmo Wi-Fi):  http://{ip}:{PORTA}/SEU-SLUG')
        print(f' Área do barbeiro:          http://{ip}:{PORTA}/barbeiro.html')
        print(f' Simulador do bot:          http://{ip}:{PORTA}/simulador.html')
        print(f' Neste PC:                  http://localhost:{PORTA}/SEU-SLUG')
        print()
        print(' Troque SEU-SLUG pelo slug da barbearia (ex.: barbearia-do-ze).')
        print(' Deixe esta janela aberta durante a demonstração.')
        print('=' * 60)
        tunel = None
        if '--internet' in sys.argv:
            print(' Abrindo o link pela internet, aguarde alguns segundos...')
            tunel = abrir_tunel()
        try:
            servidor.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if tunel:
                tunel.terminate()
