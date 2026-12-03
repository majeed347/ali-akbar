from django.contrib import admin
from .models import AppUser, BrandSettings, LedgerAccount, LedgerTransaction, SyncLog

admin.site.register(AppUser)
admin.site.register(LedgerAccount)
admin.site.register(LedgerTransaction)
admin.site.register(BrandSettings)
admin.site.register(SyncLog)
