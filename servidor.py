"""
servidor.py — deixa o Marca Aí no ar a partir deste computador, para demonstração.

Como usar: dê dois cliques em iniciar-demo.bat (ou rode: python servidor.py).
Qualquer celular no MESMO Wi-Fi abre o endereço que aparece na tela.
Para fechar, feche a janela (ou Ctrl+C).

Só usa o que já vem com o Python: nada para instalar.
Funciona como o GitHub Pages: um link como /barbearia-do-ze abre a página do cliente.
"""
import http.server
import os
import socket
import socketserver

PORTA = 8080
PASTA = os.path.dirname(os.path.abspath(__file__))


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
        try:
            servidor.serve_forever()
        except KeyboardInterrupt:
            pass
