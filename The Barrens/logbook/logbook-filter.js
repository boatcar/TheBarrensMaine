(function () {
    var filterForm = document.getElementById('logbookFilter');
    var searchInput = document.getElementById('logbookSearch');
    var topicSelect = document.getElementById('logbookTopic');
    var results = document.getElementById('logbookResults');
    var entries = Array.prototype.slice.call(document.querySelectorAll('[data-logbook-entry]'));
    var archive = document.querySelector('.field-notes-archive');
    var archiveEntries = Array.prototype.slice.call(document.querySelectorAll('.field-notes-list [data-logbook-entry]'));

    if (!filterForm || !searchInput || !topicSelect || !results || !entries.length) {
        return;
    }

    var parameters = new URLSearchParams(window.location.search);
    searchInput.value = parameters.get('search') || '';
    topicSelect.value = parameters.get('topic') || '';

    function applyFilters() {
        var searchTerm = searchInput.value.trim().toLowerCase();
        var selectedTopic = topicSelect.value;
        var visibleCount = 0;

        entries.forEach(function (entry) {
            var hiddenTags = entry.getAttribute('data-tags') || '';
            var searchableText = (entry.textContent + ' ' + hiddenTags).toLowerCase();
            var topics = (entry.getAttribute('data-topics') || '').split(' ');
            var matchesSearch = !searchTerm || searchableText.indexOf(searchTerm) !== -1;
            var matchesTopic = !selectedTopic || topics.indexOf(selectedTopic) !== -1;
            var isVisible = matchesSearch && matchesTopic;

            entry.hidden = !isVisible;
            entry.style.display = isVisible ? '' : 'none';
            if (isVisible) {
                visibleCount += 1;
            }
        });

        if (archive) {
            archive.hidden = archiveEntries.every(function (entry) {
                return entry.hidden;
            });
        }

        results.textContent = searchTerm || selectedTopic
            ? visibleCount + (visibleCount === 1 ? ' story found' : ' stories found')
            : '';

        var nextParameters = new URLSearchParams();
        if (searchTerm) {
            nextParameters.set('search', searchInput.value.trim());
        }
        if (selectedTopic) {
            nextParameters.set('topic', selectedTopic);
        }
        var nextUrl = window.location.pathname + (nextParameters.toString() ? '?' + nextParameters.toString() : '');
        window.history.replaceState({}, '', nextUrl);
    }

    filterForm.addEventListener('submit', function (event) {
        event.preventDefault();
        applyFilters();
    });
    searchInput.addEventListener('input', applyFilters);
    topicSelect.addEventListener('change', applyFilters);

    applyFilters();
})();