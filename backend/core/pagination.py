"""
Standard pagination configuration.
Prevents high-volume data fetches in a single request, balancing memory and network load.
"""

from rest_framework.pagination import PageNumberPagination


class StandardResultsSetPagination(PageNumberPagination):
    page_size = 100
    page_size_query_param = "page_size"
    # Upper limit against excessively large page_size requests from clients (OOM / DoS)
    max_page_size = 200