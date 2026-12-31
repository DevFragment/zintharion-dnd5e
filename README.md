# Zintharion — Ficha D&D 5e

Módulo para Foundry VTT (sistema **dnd5e**) com as regras e o visual do mundo de Zintharion.

- Ficha de personagem Zintharion (tema azul, verde-azulado e dourado, brasão, abas horizontais)
- Aba Ficha com espaços de magia, sentidos e favoritos (botão para preencher com armas e habilidades de uso limitado); Traços só no modo de edição
- Rank por nível (F → Ω) com emblemas
- Tabela de XP editável e níveis acima do 20
- Magias acima do 9º círculo, com espaços definidos manualmente
- Moeda **Diamante Astral** (1 DA = 10.000 PO)
- Exaustão até 10
- **Perícias novas**: Tecnologia (Int), Culinária (Sab ou Int, o maior), Liderança (Car), Pilotagem (Des), Sedução (Car), Estratégia (Int) e Engenharia (Int). Aparecem nas escolhas de perícia das classes e antecedentes (dá para desligar nas configurações) e nos talentos que dão qualquer perícia, tanto no dnd5e quanto no importador do Plutonium
- **Concentração Expandida** e **Explosão Arcana**
- **Barra de combate** no rodapé (com o token selecionado): o retrato num círculo ritual com a vida no arco e as condições em volta (Concentração e Exaustão com o número); as pedras de Ação, Ação bônus e Reação no brasão; os ícones em grupos com título (ações, características, magias por círculo com os espaços que sobram ao lado do título, itens), com abas para filtrar e o botão Expandir, que mostra tudo de uma vez com a tabela de espaços; e o disco do turno, com o deslocamento que falta num arco em volta da ampulheta, a rodada e as ferramentas (testes, descanso, ficha). Passar o mouse num ícone acende a pedra e os espaços que ele gasta. No turno do jogador, o token dele é selecionado sozinho e a barra mostra quanto do deslocamento já foi gasto. Com o campo do chat aberto ao lado, a barra encolhe para não ficar embaixo dele (ou sobe, se a tela for pequena)
- **Inventário guardado**: itens que o personagem tem mas não carrega. Não pesam, não ficam equipados, não podem ser usados e só mudam de lugar quando o Mestre libera: por personagem ou para todos, no Painel Grupo, na ficha ou no chat (`/guardado liberar`, `/guardado trancar`, com o nome do personagem se for só um). `/guardado recuperar Nome` devolve tudo ao inventário sem abrir a ficha. Trancado, o jogador pede o item e o Mestre aprova no chat. Todo movimento fica registrado no chat, e o inventário tranca sozinho quando um combate começa
- **Vouchers de recompensa**: ao subir de nível (3 ao 20, tabela editável nas configurações), o personagem ganha um voucher para cada recompensa e usa quando quiser, na seção Vouchers do Inventário. O Mestre aprova no chat e o ouro ou o item entra na ficha. Vale o maior nível já premiado: cair de nível e subir de novo não paga outra vez. Quem já está em jogo começa a contar do nível atual. O Mestre pode completar os níveis anteriores pelo painel. Voucher retido (ficha nova em nível alto ou XP insuficiente) mostra o motivo, e o jogador pode pedir a liberação. O painel Vouchers (no Painel Grupo ou `/vouchers`) mostra tudo e permite dar, liberar, cancelar e devolver
- **Painel Grupo** (Mestre, botão na aba de Atores): vida, CA, percepções passivas, CD de magia, condições, concentração e exaustão de todos os personagens; pedido de teste e de descanso curto/longo para o grupo no chat
- Sincronização de fichas com o site Zintharion (Enviar/Receber), com cópia da ficha antes de cada Receber e botão Desfazer na janela do site
- Compatibilidade com o Plutonium (botão de subir de nível, Importar e Diamante Astral na loja)
- Usa o libWrapper, se estiver ativo, para as mudanças na Concentração (recomendado)

## Instalação

No Foundry: **Configuração → Módulos Adicionais → Instalar Módulo**, e cole no campo **URL do Manifesto**:

```
https://github.com/DevFragment/zintharion-dnd5e/releases/latest/download/module.json
```

Depois ative o módulo no mundo em **Gerenciar Módulos**.

**Requisitos:** Foundry VTT v13 ou mais novo · sistema dnd5e 5.0 ou mais novo.

### Emblemas de rank

O módulo já traz um emblema para cada rank (F, E, D, C, B, A, S, SS, X, Ω). Para usar imagens próprias, coloque-as em `Data/assets/zintharion/ranks/` com o nome do rank (ex.: `F.png`, `SS.webp`, `omega.png`). Elas têm prioridade sobre as do módulo.

## Publicar uma nova versão

1. Envie as alterações (`git push`).
2. No GitHub: **Releases → Draft a new release**, crie uma tag nova no formato `v0.6.1` e clique em **Publish release**.
3. O GitHub Actions monta o `module.zip` e anexa à Release. Quem já instalou recebe o aviso de atualização no Foundry.
