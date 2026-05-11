# Zlecenia BAT Validator

## 1. Purpose
Projekt służy do automatycznej walidacji i weryfikacji raportów "Zlecenia BAT Systemowe i Formatkowe ECHO". Skrypt dba o integralność danych poprzez sprawdzanie poprawności formatów takich pól jak numer ekranu BAT, numer licencji, IMEI oraz nazwa urządzenia PADS4. W przypadku wykrycia błędów, generuje i rozsyła powiadomienia e-mail z załączonym wyeksportowanym plikiem z podświetlonymi na beżowo komórkami wymagającymi korekty, a także z dodatkowymi kolumnami opisującymi konkretne powody błędu.

## 2. Status
`production`
Skrypt posiada wbudowane zaawansowane mechanizmy zabezpieczające, które są stosowane w środowisku produkcyjnym, m.in.: kontrolę równoległych wywołań (LockService), system powiadomień awaryjnych (technical alerts) na wypadek problemów z danymi, automatyczne wznawianie (retry) wywołań API przy błędach sieciowych/Google oraz deduplikację za pomocą analizy hashów (fingerprintów) i mapowania stanów poprzednich wpisów.

## 3. Business context
- Klient/Obszar: Raportowanie i walidacja danych technicznych i instalacyjnych sprzętu (urządzenia BAT, ekrany PADS4).
- Proces: Codzienna automatyczna weryfikacja raportów wprowadzanych przez techników lub dostawców zewnętrznych do arkuszy Google przed ich przeniesieniem do systemu Master.
- Dlaczego projekt jest potrzebny: W celu zapewnienia stuprocentowej zgodności formatów (zapobieganie literówkom i braku znaków) przed dalszym wykorzystywaniem danych technicznych.
- Ryzyka biznesowe/operacyjne: Skrypt mityguje problemy "brudnych" danych w głównym systemie i oszczędza czas, automatyzując dotychczasową manualną pracę weryfikatorów, równocześnie automatyzując komunikację zwrotną do osób wprowadzających raport. Ponieważ projekt automatycznie komunikuje się e-mailowo z podwykonawcami, istnieje operacyjne ryzyko dystrybucji niewłaściwych komunikatów w razie braku nadzoru.

## 4. How it works
1. Skanuje wskazany folder w Google Drive w poszukiwaniu najnowszych arkuszy pasujących do zdefiniowanego fragmentu nazwy (`FILE_ZleceniaBATSystemoweiFormatkoweECHO2`).
2. Tworzy tymczasową kopię najnowszego arkusza, by umożliwić procesowanie pliku bez ingerencji w oryginalny raport użytkowników na Dysku.
3. Weryfikuje strukturę kolumn arkusza na podstawie wymaganych słów kluczowych.
4. Porównuje wiersze najnowszego pliku ze stanem z poprzedniej iteracji (tryb cykliczny), tworząc mapę (record keys i fingerprint hash) celem uniknięcia podwójnego procesowania tych samych linii.
5. Przeprowadza rygorystyczną analizę za pomocą precyzyjnych wyrażeń regularnych na kolumnach powiązanych z formatem sprzętowym.
6. W przypadku błędów, na tymczasowej kopii pliku podświetla problematyczne komórki narzędziem `RangeList` oraz dokleja asocjacyjne kolumny "Uwaga", opisując w wierszach powód usterki.
7. Generuje z Arkuszy plik XLSX poprzez natywny Google Blob i rozsyła spersonalizowane wiadomości e-mail w formacie HTML do grupy technicznej wraz z podsumowaniem statusu i poprawionym plikiem załącznika.
8. Trwale kasuje pliki tymczasowe użyte do procesowania.

## 5. Logical flow
`Google Drive (Report Folder) -> Temporary Sheet -> Fingerprint State Diff -> Regex Validation -> Excel Report Generation -> Temporary XLSX Download via Google API -> Gmail Dispatch`

## 6. Inputs
1. Pliki raportów (Arkusze Google/Excel)
   - Nazwa: Zależna od daty, ale zawierająca ciąg `FILE_ZleceniaBATSystemoweiFormatkoweECHO2`.
   - Lokalizacja: Folder Google Drive o ID wskazanym w kodzie.
   - Format: Spreadsheet/XLSX.
   - Krytyczne założenia: Nazwy kolumn w pliku wejściowym muszą zgadzać się ze wzorcami tekstowymi skryptu w `findColumnIndexVal` (np. `nr zlecenia`, `czy podjąłeś próbę`, `wpisz numer licencji n`). W przeciwnym razie skrypt zaliczy blokadę `KRYTYCZNE: Brak wymaganych kolumn`.
2. Zmienne / Konfiguracja w kodzie
   - Nazwa: Obiekt `CONFIG_VAL`.
   - Lokalizacja: Skrypt `Validator.gs` (linia 6-13).
   - Krytyczne założenia: Prawidłowe identyfikatory (Drive ID), prawidłowe adresy e-mail powiadomień.

## 7. Outputs
1. E-maile
   - Kto jest odbiorcą: Adres określony w `CONFIG_VAL.PRIMARY_TO` oraz grupa odbiorców `CONFIG_VAL.RECIPIENTS` podpięta w polu BCC (Ukryte Do Wiadomości).
   - Co zawiera: Raporty dzienne podsumowujące (HTML), powiadomienia o pełnej poprawności rekordów lub powiadomienia techniczne (Technical Alerts) w razie wewnętrznej awarii (Lock, API, brak kolumn).
2. Pliki XLSX
   - Kto jest odbiorcą: Dołączane do wysyłanej wiadomości e-mail dla osób z BCC.
   - Co zawiera: Analizę raportów - zawiera zakolorowane rzędy i komórki oraz opis uwag w wygenerowanych obok kolumnach analitycznych.

## 8. Configuration
Aktualnie wszystkie krytyczne ścieżki i zmienne środowiskowe znajdują się bezpośrednio w kodzie Apps Script (`Validator.gs`).

- ID folderu raportów docelowych: `stored in source code`
- Lista odbiorców BCC: `stored in source code`
- Główny adres powiadomień (To:): `stored in source code`
- Wyrażenia regularne poszczególnych zmiennych (BAT, AND, IMEI, PADS): `stored in source code`
- Zwroty wyszukiwania kolumn (aliasy nazw w pliku zlecenia): `stored in source code`

## 9. How to run
- Ręcznie: Poprzez wywołanie punktu startowego `manualValidation()` – waliduje wszystkie rekordy na pliku wejściowym bez uwzględnienia powtórzeń.
- Z harmonogramu: Poprzez wywołanie punktu startowego `cyclicValidation()` – korzysta on z argumentu cykliczności uruchamiającego proces fingerprintów w celu sprawdzenia jedynie dodanych bądź zmodyfikowanych względem poprzedniego pliku zleceń.
Z CLI lokalnego: `NIE USTALONO` (architektura Google Apps Script sugeruje wywołania bezserwerowe online).

## 10. Deployment / production setup
- Działa w ekosystemie: Google Apps Script.
- Środowisko/Konto: `NIE USTALONO` (nie ma w kodzie bezpośredniego odniesienia, przypuszczalnie wewnętrzne konto usług Google Workspace administratora / właściciela integracji).
- Trigger: Działa w oparciu o czasowe wyzwalacze (Triggery) Google Apps Script obsługujące `cyclicValidation()`.
- Reprodukcja wdrożenia: Utworzenie nowego projektu w środowisku Apps Script, wklejenie kodu, włączenie zaawansowanych usług (opcjonalnie w razie potrzeby) i utworzenie harmonogramu `Time-driven trigger` na wybrane okresy.

## 11. Permissions
- Gmail read/send: `MailApp/GmailApp` wymagane do dystrybucji e-maili awaryjnych oraz e-maili z raportami (w imieniu autoryzującego aplikację).
- Drive read/write: `DriveApp` wykorzystywane do odczytu folderu ze ścieżki ID, pobierania plików, i tworzenia/trwałego usuwania tymczasowych kopii roboczych.
- Sheets read/write: `SpreadsheetApp` wykorzystywane do modyfikacji pliku, odczytywania map i nakładania operacji zakresu (`RangeList`) na kopię przed exportem.
- external requests: `UrlFetchApp` do natywnego łączenia się z `export?format=xlsx` za pomocą OAuth 2.0 Google celem wygenerowania pliku przed załącznikiem do maila.

## 12. Risks
- Ryzyko operacyjne / zmian formatu danych (High): Jeżeli technicy zmienią nazwy kolumn w pliku, system wejdzie w Fail-Safe blokując walidację, co wstrzyma przepływ na dany dzień i rzuci powiadomieniem technicznym "Awaria analizy raportu: Brak kolumn".
- Ryzyko niepotrzebnych powiadomień do podwykonawców (Medium): Wysyłka jest zdefiniowana do "grupy". Jeżeli wprowadzono w BCC zły adres, osoby obce otrzymają logi biznesowe procesów z załącznikami.
- Ryzyko opóźnień API (Medium): Proces wyciągania pliku jako pobieralnego Blob'a w `export?format=xlsx` ma wysokie prawdopodobieństwo okazjonalnych błędów HTTP 500 po stronie Google. Kod posiada Retry, ale może to nadal stanowić rzadki "bottleneck".
- Ryzyko limitów Apps Script: System wyciąga `data.length`. W przypadku arkuszy z kilkudziesięcioma tysiącami rzędów, skrypt może uderzyć w limit 6 minut czasu wykonywania Google (Execution Limit). Skrypt używa pętli bez przerw i map bez optymalizacji zapytań chunkowych dla gigantycznych baz.
- Ryzyko podwójnego wykonania: Zostało zmitygowane poprzez `LockService`. Warto nadmienić że gdy `LockService` padnie przy wielokrotnej próbie, walidacja się wyłączy i wyśle techniczny alert.

## 13. Troubleshooting

| Problem | Likely cause | What to check |
|---|---|---|
| Otrzymano awarię o braku kolumn (`KRYTYCZNE: Brak wymaganych kolumn`) | Zewnętrzny dostawca zmienił nagłówek kolumny na niewpisany na naszą listę autoryzacyjną. | Otworzyć oryginalny plik, zweryfikować pierwszy wiersz, upewnić się, że nagłówki takie jak "numer ekranu bat" czy "wpisz numer licencji n" się tam znajdują lub odpowiednio poszerzyć listę słów w `Validator.gs`. |
| Awaria blokady ("Nakładanie się procesów walidatora") | Triggery czasowe Apps Script uruchomiono zbyt szybko względem siebie lub ostatni cykl zawiesił się na wywołaniach API. | Proces po prostu bezpiecznie zamknie działanie. W przypadku nawrotów błędu zwiększ odstępy czasu w menedżerze uruchomień wyzwalaczy w panelu Google Apps Script. |
| Otrzymano mail `Krytyczny błąd skryptu weryfikacji` ze stosem błędów | Spodziewany problem wewnętrzny lub błąd rzucony przez `UrlFetchApp` blob eksportu. | Należy przejść do sekcji Logs/Wykonywania w Google Apps Script by znaleźć linijkę stack-trace. Często powodem mogą być błędy serwerów Google (500). |
| Urządzenia PADS4 o rzadkim nowym formacie nie chcą przejść walidacji | Obowiązujący klient ma nowy styl numeryczny a regex jest sztywny. | Należy uaktualnić logikę formatującą w `REGEX_PADS` oraz w funkcji opisowej `getReasonPADS()`. |

## 14. Maintenance notes
- Otrzymywanie maili z błędami jest powszechne podczas drobnych usterek w Google Drive (LockService/Blob Export). Jeżeli skrypt po awarii automatycznie nie powtórzy poprawnego działania podczas cy cycle na nowo – będzie wymagał wejścia w zakładkę "Wykonywania" (Executions) i analizy logów.
- Po ewentualnej zmianie nazewnictwa i standaryzacji nazw arkuszy zewnętrznych, należy zmodyfikować stałą `FILE_NAME_PART` w `CONFIG_VAL` w przeciwnym razie validator zignoruje pliki.
- Gdy ulegnie zmianie struktura kolumn w plikach źródłowych od dostawcy, wymagana będzie aktualizacja tablic z listą aliasów (np. `['wpisz numer licencji n', 'nsign player']`) zasilających parametry wewnętrzne.

## 15. Project registry data

| Field | Value |
|---|---|
| project_name | Zlecenia BAT Validator |
| repository_name | vcsystem_validation |
| client_or_area | Zlecenia Instalacyjne / Walidacja jakości (BAT/PADS4/ECHO) |
| system | Google Apps Script |
| project_type | Automation / Validation Tool |
| status | production |
| current_location | Google Apps Script Environment |
| production_risk | medium |
| data_sensitivity | internal/client-data |
| main_input | Arkusze (XLSX/Google Sheets) z Dysku Google |
| main_output | Pliki raportowe XLSX oraz wysyłka poprzez Gmail |
| automation_schedule | NIE USTALONO (Prawdopodobnie użyty Time-Driven Trigger Google) |
| external_services | API Google Workspace (Drive, Sheets, Gmail) |
| required_secrets | Brak (Korzysta z OAuth serwisu uruchamiającego aplikację) |
| documentation_status | Good |
| next_action | Przenieść wrażliwe dane z `CONFIG_VAL` (w tym maile awaryjne i grupy BCC) do środowiska Properties Service. |

## 16. Open questions
- Z jaką dokładnie częstotliwością został uruchomiony harmonogram i trigger w Google Apps Script dla wywołań w trybie Inkrementalnym (`cyclicValidation`)?
- Kto jest właścicielem konta z autoryzacją środowiska Google wykonującego wszystkie procesy (tworzenie plików na Drive i wysyłka logów via E-Mail)?
- Czy planowane są inne raporty wejściowe poza `FILE_ZleceniaBATSystemoweiFormatkoweECHO2` wymagające integracji z innym algorytmem regex?
