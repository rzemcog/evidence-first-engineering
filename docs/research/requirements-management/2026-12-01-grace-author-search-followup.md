# GRACE: дополнительный поиск авторского проекта и Vector Grace

Дата: 2026-12-01. Дополнительные результаты [проверки происхождения](2026-12-01-grace-provenance.md). Статус: исследовательские находки, не утверждённые требования.

## Поиск оригинальной реализации

- GitHub repository search (`user:TurboPlanner`, per_page=100) вернул два публичных репозитория: [imagen-openrouter](https://github.com/TurboPlanner/imagen-openrouter) и [worker](https://github.com/TurboPlanner/worker). API contents для worker вернул один README.md, содержащий только заголовок worker. Это не подтверждает наличие публичного исходного кода GRACE у данного пользователя.
- В [публичном канале автора](https://t.me/s/turboproject) найдены поздние упоминания перехода от разметки функций к разметке модулей. В [архиве октябрьских постов](https://tgchannels.org/channel/turboproject?first=-60&lang=all&size=30&start=5441) автор описывает новый реестр и EBT, но не найдена ссылка на код именно новой версии. Поиск Telegram не исчерпывающий: поиск по параметру q=GRACE недоступен через веб-инструмент, часть материалов чата/файлов может быть не индексирована.
- [taskctl-oss](https://github.com/fotowizzard/taskctl-oss) и [публикация на Вастрик.Клуб](https://vas3k.club/post/31661/) независимо описывают osovv/grace-marketplace как отдельную реализацию идей Иванова. Это не утверждение самого Иванова о каноничности.
- Статус авторского нового GRACE: публичная реализация не обнаружена; гипотеза о непубличности не доказана.

## Новый кандидат: Vector Grace 2.0

[Osmosy/vector-grace](https://github.com/Osmosy/vector-grace) — отдельная реконструкция по публикациям канала автора. README прямо указывает это происхождение. GitHub API: pushed_at 2026-11-19T15:50:57Z; HEAD main [4b8385b7c25dc3d4b11fa7045e1de7d3b20d6f62](https://github.com/Osmosy/vector-grace/commit/4b8385b7c25dc3d4b11fa7045e1de7d3b20d6f62). [artbear/vector-grace](https://github.com/artbear/vector-grace) по API является его форком.

Источники для следующего анализа (ссылки на закреплённый SHA):
- [README](https://github.com/Osmosy/vector-grace/blob/4b8385b7c25dc3d4b11fa7045e1de7d3b20d6f62/README.md)
- [RFC и реестр](https://github.com/Osmosy/vector-grace/blob/4b8385b7c25dc3d4b11fa7045e1de7d3b20d6f62/references/requirements-registry-rfc-culture.md): прочитан; различает исходный текст, производные артефакты, предпосылки доказательств, проверки и неподтверждённые утверждения автора.
- [registry](https://github.com/Osmosy/vector-grace/tree/4b8385b7c25dc3d4b11fa7045e1de7d3b20d6f62/registry): README описывает parse, coverage, drift, replay, measure, привязку к байтовым спанам, пример mini и 35 тестов. Исходный код и результаты тестов в этой проверке не аудировались.
- [EBT](https://github.com/Osmosy/vector-grace/blob/4b8385b7c25dc3d4b11fa7045e1de7d3b20d6f62/references/ebt-evidence-based-testing.md), [семантические инварианты](https://github.com/Osmosy/vector-grace/blob/4b8385b7c25dc3d4b11fa7045e1de7d3b20d6f62/references/semantic-invariants-soft-logic.md), [журналы и evidence](https://github.com/Osmosy/vector-grace/blob/4b8385b7c25dc3d4b11fa7045e1de7d3b20d6f62/references/grace-tests-as-logs-and-evidence.md), [experiments](https://github.com/Osmosy/vector-grace/tree/4b8385b7c25dc3d4b11fa7045e1de7d3b20d6f62/experiments): обнаружены в README; требуют самостоятельной проверки.

Объекты исследования: авторская методология, GRACE Marketplace и Vector Grace рассматриваются раздельно. Vector Grace особенно релевантен поздним публикациям EBT/LDD и RFC, но каноничность не установлена. Выбор композиции не сделан. Не приписывать заявленные возможности авторскому проекту и не считать README доказательством выполнения проверок.
