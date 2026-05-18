# About
Данный проект является идейным продолжением проекта /Users/steinv/Projects/BitGN-Competition. 
BitGN-Competition основан на Codex CLI Harness, данный проект будет основан на персонализированном PI Agents Harness под задачи BitGN-Competition.

# Task Statement
Разработать работающую систему - harness на основе PI Agents, для решения задач BitGN-Competition.
Система должна поддерживать AGENTS.md, Skills, internal todo, python environment, а так же быть максимально нативной для решения задач BitGN-Competition.

# Request
Поскольку агент BitGN-Competition показал неплохие результаты, я предполагаю наследование ключевых элементов. 
Что должно быть:
- Авто подгружаемый AGENTS.md - наследуется от BitGN-Competition.
- User prompt, skills так же наследуются от BitGN-Competition с возможной последующей корректировкой. Агент должен уметь взаимодействовать с механизмом skills.
- Инструмент TODO для агента.
- Отдельная среда - директория для работы агента, обновляемая каждую новую задачу. 
- Авторизация через oAuth ChatGPT для использования моделей по подписке. А так же механизм нескольких профилей - аналогично тому, что было в BitGN-Competition.

Отличия от BitGN-Competition:
- Сделать явное, нормальное прокси заместо вызова команд через cli wrappers bitgn -- чтобы агент наиболее нативно принадлежал среде соревнования и решал задачи без лишнего friction.
