import Contacts
import EventKit
import Foundation

// MARK: - Output Helpers

func writeJSON(_ object: [String: Any]) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: object, options: [])) ?? Data("{\"ok\":false,\"error\":\"Failed to encode JSON\"}".utf8)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
    exit((object["ok"] as? Bool) == true ? 0 : 1)
}

func fail(_ message: String) -> Never {
    writeJSON(["ok": false, "error": message])
}

func succeed(_ data: Any) -> Never {
    writeJSON(["ok": true, "data": data])
}

// MARK: - Date Formatting

let localIsoFormatter: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = TimeZone.current
    f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
    return f
}()

func isoString(_ date: Date?) -> String {
    guard let date else { return "" }
    return localIsoFormatter.string(from: date)
}

func dateFromEpoch(_ value: Any?) -> Date? {
    if let n = value as? Double { return Date(timeIntervalSince1970: n) }
    if let n = value as? Int { return Date(timeIntervalSince1970: Double(n)) }
    return nil
}

func dueComponents(from date: Date) -> DateComponents {
    var comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
    comps.timeZone = TimeZone.current
    return comps
}

// MARK: - TCC Authorization

func requestCalendarAccess(_ store: EKEventStore) {
    let sem = DispatchSemaphore(value: 0)
    var granted = false
    var authError: Error?

    if #available(macOS 14.0, *) {
        store.requestFullAccessToEvents { ok, err in
            granted = ok
            authError = err
            sem.signal()
        }
    } else {
        store.requestAccess(to: .event) { ok, err in
            granted = ok
            authError = err
            sem.signal()
        }
    }
    sem.wait()

    if !granted {
        if let authError {
            fail("macOS denied Calendar access (\(authError.localizedDescription)). Enable permission in System Settings → Privacy & Security → Calendars for Noa Agent, then retry.")
        }
        fail("macOS denied Calendar access. Enable permission in System Settings → Privacy & Security → Calendars for Noa Agent, then retry.")
    }
}

func requestRemindersAccess(_ store: EKEventStore) {
    let sem = DispatchSemaphore(value: 0)
    var granted = false
    var authError: Error?

    if #available(macOS 14.0, *) {
        store.requestFullAccessToReminders { ok, err in
            granted = ok
            authError = err
            sem.signal()
        }
    } else {
        store.requestAccess(to: .reminder) { ok, err in
            granted = ok
            authError = err
            sem.signal()
        }
    }
    sem.wait()

    if !granted {
        if let authError {
            fail("macOS denied Reminders access (\(authError.localizedDescription)). Enable permission in System Settings → Privacy & Security → Reminders for Noa Agent, then retry.")
        }
        fail("macOS denied Reminders access. Enable permission in System Settings → Privacy & Security → Reminders for Noa Agent, then retry.")
    }
}

func requestContactsAccess(_ store: CNContactStore) {
    let sem = DispatchSemaphore(value: 0)
    var granted = false
    var authError: Error?

    store.requestAccess(for: .contacts) { ok, err in
        granted = ok
        authError = err
        sem.signal()
    }
    sem.wait()

    if !granted {
        if let authError {
            fail("macOS denied Contacts access (\(authError.localizedDescription)). Enable permission in System Settings → Privacy & Security → Contacts for Noa Agent, then retry.")
        }
        fail("macOS denied Contacts access. Enable permission in System Settings → Privacy & Security → Contacts for Noa Agent, then retry.")
    }
}

// MARK: - Calendar Commands

func isRecurring(_ event: EKEvent) -> Bool {
    return event.hasRecurrenceRules || event.isDetached
}

// Every occurrence of a recurring event shares one identifier, and looking it up alone returns the first one.
// The occurrence start picks the right one; a start that matches nothing fails instead of falling back.
func resolveEvent(_ store: EKEventStore, _ args: [String: Any]) -> EKEvent {
    let uid = (args["uid"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let calendarFilter = (args["calendar"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let occurrence = dateFromEpoch(args["occurrenceEpoch"])
    let found = findEvent(store, uid: uid, calendarFilter: calendarFilter)

    guard let occurrence else {
        guard let found else { fail("Calendar event not found.") }
        if isRecurring(found) {
            fail("This is a recurring event. Pass occurrenceStart: the start of the occurrence to change, as returned by mac_calendar_list_events.")
        }
        return found
    }
    func matches(_ event: EKEvent) -> Bool {
        return abs(event.startDate.timeIntervalSince(occurrence)) < 1
    }
    if let found, !isRecurring(found), matches(found) { return found }
    let predicate = store.predicateForEvents(
        withStart: occurrence.addingTimeInterval(-1), end: occurrence.addingTimeInterval(86_400), calendars: nil)
    let candidates = store.events(matching: predicate).filter {
        ($0.eventIdentifier == uid || $0.calendarItemExternalIdentifier == uid)
            && (calendarFilter.isEmpty || $0.calendar?.title == calendarFilter) && matches($0)
    }
    guard let event = candidates.first else {
        fail("No occurrence of this event starts at \(isoString(occurrence)). List the calendar again and use the start it returns.")
    }
    return event
}

func findEvent(_ store: EKEventStore, uid: String, calendarFilter: String) -> EKEvent? {
    if let direct = store.event(withIdentifier: uid) {
        if calendarFilter.isEmpty || direct.calendar?.title == calendarFilter {
            return direct
        }
    }
    let externals = store.calendarItems(withExternalIdentifier: uid).compactMap { $0 as? EKEvent }
    if let match = externals.first(where: { calendarFilter.isEmpty || $0.calendar?.title == calendarFilter }) {
        return match
    }
    return nil
}

func handleCalendarList(_ args: [String: Any]) {
    guard let startDate = dateFromEpoch(args["startEpoch"]),
          let endDate = dateFromEpoch(args["endEpoch"]) else {
        fail("startEpoch and endEpoch are required.")
    }
    let calendarFilter = (args["calendar"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

    let store = EKEventStore()
    requestCalendarAccess(store)

    let allCalendars = store.calendars(for: .event)
    let targetCalendars: [EKCalendar]
    if calendarFilter.isEmpty {
        targetCalendars = allCalendars
    } else {
        targetCalendars = allCalendars.filter { $0.title == calendarFilter }
        if targetCalendars.isEmpty {
            succeed(["events": []])
        }
    }

    let predicate = store.predicateForEvents(withStart: startDate, end: endDate, calendars: targetCalendars)
    let events = store.events(matching: predicate).sorted { a, b in
        if a.startDate != b.startDate {
            return a.startDate < b.startDate
        }
        return (a.title ?? "") < (b.title ?? "")
    }

    let items: [[String: Any]] = events.map { ev in
        var row: [String: Any] = [
            "uid": ev.eventIdentifier ?? ev.calendarItemExternalIdentifier ?? "",
            "calendar": ev.calendar?.title ?? "",
            "title": ev.title ?? "",
            "start": isoString(ev.startDate),
            "end": isoString(ev.endDate),
        ]
        if isRecurring(ev) {
            row["recurring"] = true
        }
        if let loc = ev.location, !loc.isEmpty {
            row["location"] = loc
        }
        if let notes = ev.notes, !notes.isEmpty {
            row["notes"] = notes
        }
        return row
    }
    succeed(["events": items])
}

func handleCalendarCreate(_ args: [String: Any]) {
    let title = (args["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty,
          let startDate = dateFromEpoch(args["startEpoch"]),
          let endDate = dateFromEpoch(args["endEpoch"]) else {
        fail("title, startEpoch, and endEpoch are required.")
    }
    let calendarName = (args["calendar"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let location = (args["location"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let notes = (args["notes"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

    let store = EKEventStore()
    requestCalendarAccess(store)

    let allCalendars = store.calendars(for: .event)
    let targetCalendar: EKCalendar?
    if !calendarName.isEmpty {
        targetCalendar = allCalendars.first(where: { $0.title == calendarName && $0.allowsContentModifications })
            ?? allCalendars.first(where: { $0.title == calendarName })
        if targetCalendar == nil {
            fail("Calendar not found: \(calendarName)")
        }
    } else {
        targetCalendar = store.defaultCalendarForNewEvents
            ?? allCalendars.first(where: { $0.allowsContentModifications })
    }
    guard let cal = targetCalendar else {
        fail("No writable calendar available.")
    }
    if !cal.allowsContentModifications {
        fail("Calendar is read-only: \(cal.title)")
    }

    let event = EKEvent(eventStore: store)
    event.calendar = cal
    event.title = title
    event.startDate = startDate
    event.endDate = endDate
    if !location.isEmpty { event.location = location }
    if !notes.isEmpty { event.notes = notes }

    do {
        try store.save(event, span: .thisEvent, commit: true)
    } catch {
        fail("Failed to create calendar event: \(error.localizedDescription)")
    }

    succeed([
        "calendar": cal.title,
        "uid": event.eventIdentifier ?? "",
    ])
}

func handleCalendarFind(_ args: [String: Any]) {
    let uid = (args["uid"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !uid.isEmpty else { fail("uid is required.") }

    let store = EKEventStore()
    requestCalendarAccess(store)

    let event = resolveEvent(store, args)
    succeed([
        "calendar": event.calendar?.title ?? "",
        "title": event.title ?? "",
        "start": isoString(event.startDate),
        "startEpoch": event.startDate.timeIntervalSince1970,
        "recurring": isRecurring(event),
    ])
}

func handleCalendarUpdate(_ args: [String: Any]) {
    let uid = (args["uid"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !uid.isEmpty else { fail("uid is required.") }

    let store = EKEventStore()
    requestCalendarAccess(store)

    let event = resolveEvent(store, args)

    if let newTitle = args["title"] as? String {
        let trimmed = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { event.title = trimmed }
    }
    if let startDate = dateFromEpoch(args["startEpoch"]) {
        event.startDate = startDate
    }
    if let endDate = dateFromEpoch(args["endEpoch"]) {
        event.endDate = endDate
    }
    if let location = args["location"] as? String {
        event.location = location.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if let notes = args["notes"] as? String {
        event.notes = notes.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    do {
        try store.save(event, span: .thisEvent, commit: true)
    } catch {
        fail("Failed to update calendar event: \(error.localizedDescription)")
    }

    succeed(["calendar": event.calendar?.title ?? ""])
}

func handleCalendarDelete(_ args: [String: Any]) {
    let uid = (args["uid"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !uid.isEmpty else { fail("uid is required.") }

    let store = EKEventStore()
    requestCalendarAccess(store)

    let event = resolveEvent(store, args)
    let calName = event.calendar?.title ?? ""

    do {
        try store.remove(event, span: .thisEvent, commit: true)
    } catch {
        fail("Failed to delete calendar event: \(error.localizedDescription)")
    }

    succeed(["calendar": calName])
}

// MARK: - Reminders Commands

func fetchIncompleteReminders(_ store: EKEventStore, calendars: [EKCalendar]?) -> [EKReminder] {
    let predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: calendars)
    let sem = DispatchSemaphore(value: 0)
    var result: [EKReminder] = []
    store.fetchReminders(matching: predicate) { reminders in
        result = reminders ?? []
        sem.signal()
    }
    sem.wait()
    return result
}

func findIncompleteReminder(_ store: EKEventStore, id: String, title: String, listFilter: String) -> EKReminder? {
    if !id.isEmpty, let item = store.calendarItem(withIdentifier: id) as? EKReminder {
        if !item.isCompleted && (listFilter.isEmpty || item.calendar?.title == listFilter) {
            return item
        }
    }
    let allLists = store.calendars(for: .reminder)
    let targetLists = listFilter.isEmpty ? allLists : allLists.filter { $0.title == listFilter }
    if targetLists.isEmpty { return nil }
    let reminders = fetchIncompleteReminders(store, calendars: targetLists)
    if !id.isEmpty {
        return reminders.first(where: { $0.calendarItemIdentifier == id || $0.calendarItemExternalIdentifier == id })
    }
    return reminders.first(where: { $0.title == title })
}

func handleRemindersList(_ args: [String: Any]) {
    let listFilter = (args["list"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let limit = max(1, min(100, args["limit"] as? Int ?? 50))

    let store = EKEventStore()
    requestRemindersAccess(store)

    let allLists = store.calendars(for: .reminder)
    let targetLists: [EKCalendar]
    if listFilter.isEmpty {
        targetLists = allLists
    } else {
        targetLists = allLists.filter { $0.title == listFilter }
        if targetLists.isEmpty {
            succeed(["reminders": []])
        }
    }

    let reminders = fetchIncompleteReminders(store, calendars: targetLists)
    let items: [[String: Any]] = reminders.prefix(limit).map { r in
        var row: [String: Any] = [
            "id": r.calendarItemIdentifier,
            "list": r.calendar?.title ?? "",
            "title": r.title ?? "",
        ]
        if let comps = r.dueDateComponents, let dueDate = Calendar.current.date(from: comps) {
            row["due"] = isoString(dueDate)
        }
        if let notes = r.notes, !notes.isEmpty {
            row["notes"] = notes
        }
        return row
    }
    succeed(["reminders": items])
}

func handleRemindersCreate(_ args: [String: Any]) {
    let title = (args["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty else { fail("title is required.") }
    let listName = (args["list"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let notes = (args["notes"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let dueDate = dateFromEpoch(args["dueEpoch"])

    let store = EKEventStore()
    requestRemindersAccess(store)

    let allLists = store.calendars(for: .reminder)
    let targetList: EKCalendar?
    if !listName.isEmpty {
        targetList = allLists.first(where: { $0.title == listName && $0.allowsContentModifications })
            ?? allLists.first(where: { $0.title == listName })
        if targetList == nil {
            fail("Reminder list not found: \(listName)")
        }
    } else {
        targetList = store.defaultCalendarForNewReminders()
            ?? allLists.first(where: { $0.allowsContentModifications })
    }
    guard let list = targetList else {
        fail("No writable reminder list available.")
    }

    let reminder = EKReminder(eventStore: store)
    reminder.calendar = list
    reminder.title = title
    if !notes.isEmpty { reminder.notes = notes }
    if let dueDate { reminder.dueDateComponents = dueComponents(from: dueDate) }

    do {
        try store.save(reminder, commit: true)
    } catch {
        fail("Failed to create reminder: \(error.localizedDescription)")
    }

    succeed([
        "list": list.title,
        "id": reminder.calendarItemIdentifier,
    ])
}

func handleRemindersComplete(_ args: [String: Any]) {
    let id = (args["id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let title = (args["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !id.isEmpty || !title.isEmpty else { fail("id or title is required.") }
    let listFilter = (args["list"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

    let store = EKEventStore()
    requestRemindersAccess(store)

    guard let reminder = findIncompleteReminder(store, id: id, title: title, listFilter: listFilter) else {
        fail("No matching incomplete reminder found.")
    }
    let listName = reminder.calendar?.title ?? ""
    reminder.isCompleted = true
    reminder.completionDate = Date()

    do {
        try store.save(reminder, commit: true)
    } catch {
        fail("Failed to complete reminder: \(error.localizedDescription)")
    }

    succeed([
        "list": listName,
        "id": reminder.calendarItemIdentifier,
    ])
}

func handleRemindersUpdate(_ args: [String: Any]) {
    let id = (args["id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let title = (args["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !id.isEmpty || !title.isEmpty else { fail("id or title is required.") }
    let listFilter = (args["list"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

    let store = EKEventStore()
    requestRemindersAccess(store)

    guard let reminder = findIncompleteReminder(store, id: id, title: title, listFilter: listFilter) else {
        fail("No matching incomplete reminder found.")
    }

    if let newTitle = args["newTitle"] as? String {
        let trimmed = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { reminder.title = trimmed }
    }
    if let dueDate = dateFromEpoch(args["dueEpoch"]) {
        reminder.dueDateComponents = dueComponents(from: dueDate)
    }
    if let notes = args["notes"] as? String {
        reminder.notes = notes.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    do {
        try store.save(reminder, commit: true)
    } catch {
        fail("Failed to update reminder: \(error.localizedDescription)")
    }

    succeed([
        "list": reminder.calendar?.title ?? "",
        "id": reminder.calendarItemIdentifier,
        "title": reminder.title ?? "",
    ])
}

// MARK: - Contacts Commands

func handleContactsSearch(_ args: [String: Any]) {
    let query = (args["query"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !query.isEmpty else { fail("query is required.") }
    let limit = max(1, min(50, args["limit"] as? Int ?? 20))

    let store = CNContactStore()
    requestContactsAccess(store)

    let keys: [CNKeyDescriptor] = [
        CNContactGivenNameKey as CNKeyDescriptor,
        CNContactMiddleNameKey as CNKeyDescriptor,
        CNContactFamilyNameKey as CNKeyDescriptor,
        CNContactNicknameKey as CNKeyDescriptor,
        CNContactOrganizationNameKey as CNKeyDescriptor,
        CNContactEmailAddressesKey as CNKeyDescriptor,
        CNContactPhoneNumbersKey as CNKeyDescriptor,
        CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
    ]

    let request = CNContactFetchRequest(keysToFetch: keys)
    var matches: [[String: Any]] = []

    do {
        try store.enumerateContacts(with: request) { contact, stop in
            if matches.count >= limit {
                stop.pointee = true
                return
            }
            let fullName = (CNContactFormatter.string(from: contact, style: .fullName) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let displayName = !fullName.isEmpty
                ? fullName
                : (!contact.organizationName.isEmpty ? contact.organizationName : contact.nickname)
            let org = contact.organizationName.trimmingCharacters(in: .whitespacesAndNewlines)
            let emails = contact.emailAddresses.map { ($0.value as String).trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            let phones = contact.phoneNumbers.map { $0.value.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }

            let haystack = [displayName, contact.nickname, org] + emails + phones
            let matched = haystack.contains { $0.range(of: query, options: .caseInsensitive) != nil }
            if matched {
                var row: [String: Any] = [
                    "name": displayName,
                    "emails": emails,
                    "phones": phones,
                ]
                if !org.isEmpty {
                    row["organization"] = org
                }
                matches.append(row)
            }
        }
    } catch {
        fail("Failed to search contacts: \(error.localizedDescription)")
    }

    succeed(["contacts": matches])
}

// MARK: - Main Dispatch

let cliArgs = CommandLine.arguments
guard cliArgs.count >= 2 else {
    fail("Usage: noa-mac-helper <command> [json]")
}
let command = cliArgs[1]
let payloadRaw = cliArgs.count >= 3 ? cliArgs[2] : "{}"
guard let payloadData = payloadRaw.data(using: .utf8),
      let parsed = try? JSONSerialization.jsonObject(with: payloadData, options: []),
      let payload = parsed as? [String: Any] else {
    fail("Invalid JSON payload.")
}

switch command {
case "calendar-list":
    handleCalendarList(payload)
case "calendar-create":
    handleCalendarCreate(payload)
case "calendar-find":
    handleCalendarFind(payload)
case "calendar-update":
    handleCalendarUpdate(payload)
case "calendar-delete":
    handleCalendarDelete(payload)
case "reminders-list":
    handleRemindersList(payload)
case "reminders-create":
    handleRemindersCreate(payload)
case "reminders-complete":
    handleRemindersComplete(payload)
case "reminders-update":
    handleRemindersUpdate(payload)
case "contacts-search":
    handleContactsSearch(payload)
default:
    fail("Unknown command: \(command)")
}
